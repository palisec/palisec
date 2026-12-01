import "server-only";
import { createPublicClient, decodeFunctionData, getAddress, isAddress, isHash, parseAbi, type Address, type Hex } from "viem";
import type { X402Payment } from "@palisec/policy-schema";
import { networkLabel, type NetworkId } from "@/lib/networks";
import { permit2Digest, resourceHash, safeMessageHash, safeMessageTypedData, TENDER, type SwapPermit } from "@/lib/x402";
import type { AgentContext } from "./access";
import { chainEnabled, chainTransport } from "./config";
import { db, type Row } from "./db";
import { BadRequest, HttpError } from "./http";
import { createOperation, effectiveState, getOperation, type DecisionResponse } from "./operations";
import { inspectAccount, palisecSigner } from "./smart-accounts";

/*
 * x402 payments through Tender. The agent asks Palisec to co-sign one Permit2 witness transfer: the server decodes it,
 * checks it matches what the API asked for (merchant, amount, resource URL), and both engines decide it under the
 * account's policy. On ALLOW, Palisec signs the SafeMessage for that exact Permit2 digest, once. The facilitator then
 * checks the Safe's isValidSignature with the agent's and Palisec's signatures, and Permit2 checks it again on chain.
 */

const UINT = /^(0|[1-9][0-9]{0,77})$/;
/** Tender's settle(), to bind a reported settlement to the payment it settles. */
const SETTLE_ABI = parseAbi([
  "struct TokenPermissions { address token; uint256 amount; }",
  "struct PermitTransferFrom { TokenPermissions permitted; uint256 nonce; uint256 deadline; }",
  "struct Payment { address merchant; uint256 amountOut; uint256 fee; bytes32 resource; }",
  "function settle(PermitTransferFrom permit, address payer, Payment payment, bytes signature, address router, bytes swapData) returns (uint256)",
]);
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const MAX_URL = 2048;

const fail = (msg: string): never => {
  throw new BadRequest(msg);
};
const obj = (v: unknown, what: string): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : fail(`${what} must be an object`));
const only = (o: Record<string, unknown>, what: string, keys: string[]) => {
  for (const k of Object.keys(o)) if (!keys.includes(k)) fail(`Unknown field: ${what}${k}`);
};
const addr = (v: unknown, what: string): Address => (typeof v === "string" && isAddress(v, { strict: false }) ? getAddress(v) : fail(`${what} must be a 20-byte hex address`));
const uint = (v: unknown, what: string): string => (typeof v === "string" && UINT.test(v) ? v : fail(`${what} must be a non-negative integer string`));

export interface PaymentRequest {
  request_id: string;
  chain_id: number;
  resource_url: string;
  payment: X402Payment;
  permit: SwapPermit;
}

/**
 * Reads an agent's payment request. The signed fields are taken as the agent will sign them; the 402 requirements
 * they answer are checked against them here (merchant, amount, resource), so the decision records what was paid for.
 */
export function parsePaymentRequest(body: Record<string, unknown>): PaymentRequest {
  only(body, "", ["request_id", "chain_id", "resource_url", "requirements", "permit", "payment", "spender", "permit2", "pay_with"]);
  const { request_id, chain_id, resource_url } = body;
  if (typeof request_id !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(request_id)) fail("request_id must be 1-128 characters of A-Z a-z 0-9 _ . : -");
  if (typeof chain_id !== "number" || !Number.isInteger(chain_id)) fail("chain_id must be an integer");
  if (typeof resource_url !== "string" || resource_url.length > MAX_URL || !/^https?:\/\/\S+$/.test(resource_url)) fail(`resource_url must be the http(s) URL paid for, at most ${MAX_URL} characters`);
  const req = obj(body.requirements, "requirements");
  only(req, "requirements.", ["scheme", "network", "amount", "asset", "pay_to"]);
  if (req.scheme !== "tender-swap") fail('requirements.scheme must be "tender-swap": a smart account pays through Tender\'s tender-swap scheme');
  if (req.network !== `eip155:${chain_id}`) fail(`requirements.network must be eip155:${chain_id}`);
  const reqAmount = uint(req.amount, "requirements.amount");
  addr(req.asset, "requirements.asset");
  const payTo = addr(req.pay_to, "requirements.pay_to");
  const permit = obj(body.permit, "permit");
  only(permit, "permit.", ["token", "amount", "nonce", "deadline"]);
  const token = addr(permit.token, "permit.token");
  const amount = uint(permit.amount, "permit.amount");
  const nonce = uint(permit.nonce, "permit.nonce");
  if (typeof permit.deadline !== "number" || !Number.isInteger(permit.deadline) || permit.deadline < 0) fail("permit.deadline must be unix seconds");
  const deadline = permit.deadline as number;
  const pay = obj(body.payment, "payment");
  only(pay, "payment.", ["merchant", "amount_out", "fee", "resource"]);
  const merchant = addr(pay.merchant, "payment.merchant");
  const amountOut = uint(pay.amount_out, "payment.amount_out");
  const fee = uint(pay.fee, "payment.fee");
  // Optional: keccak256 of resource_url, computed here when absent (clients without keccak send none).
  if (pay.resource !== undefined && (typeof pay.resource !== "string" || !BYTES32.test(pay.resource))) fail("payment.resource must be 32 bytes of hex");
  const resource = (pay.resource === undefined ? resourceHash(resource_url as string) : (pay.resource as string).toLowerCase()) as Hex;
  const spender = addr(body.spender, "spender");
  const permit2 = addr(body.permit2, "permit2");
  const payWith = addr(body.pay_with, "pay_with");
  // What the API asked for must be what is signed.
  if (merchant !== payTo) fail("payment.merchant must be the requirements' pay_to");
  if (amountOut !== reqAmount) fail("payment.amount_out must be the requirements' amount");
  if (resource !== resourceHash(resource_url as string)) fail("payment.resource must be keccak256 of resource_url");
  return {
    request_id: request_id as string,
    chain_id: chain_id as number,
    resource_url: resource_url as string,
    payment: { rail: "tender", permit2, spender, token, amount, nonce, deadline, merchant, amount_out: amountOut, fee, resource, pay_with: payWith },
    permit: { permit: { permitted: { token, amount }, nonce, deadline: String(deadline) }, payment: { merchant, amountOut, fee, resource } },
  };
}

function client(chainId: number) {
  if (!chainEnabled(chainId)) throw new HttpError(409, "PS_CHAIN_001", `${networkLabel(chainId)} is not enabled on this deployment.`);
  return createPublicClient({ transport: chainTransport(chainId as NetworkId) });
}

export interface PaymentSignature {
  /** The witness's resource: keccak256 of the URL paid for. */
  resource: Hex;
  permit2_digest: Hex;
  safe_message_hash: Hex;
  /** The SafeMessage typed data the agent signs with its own key (eth_signTypedData_v4). */
  typed_data: ReturnType<typeof safeMessageTypedData>;
  palisec_signer: Address | null;
  palisec_signature: Hex | null;
}

/**
 * Signs the SafeMessage for a decided payment. The first signature marks the decision as co-signed; asking again (a lost
 * response, an idempotent retry) returns the same deterministic signature over the same digest and grants nothing new.
 */
async function cosign(agent: AgentContext, chainId: number, account: Address, operationId: string, digest: Hex): Promise<{ signer: Address; signature: Hex }> {
  // A stop or a pause after the decision still stops the signature, on every path (first answer, retry, approval).
  if (agent.emergencyStop) throw new HttpError(409, "PS_PAUSED_001", "The organization's emergency stop is on. Nothing was signed.", true);
  if (agent.agentStatus !== "active") throw new HttpError(409, "PS_PAUSED_001", `Agent ${agent.agentId} is ${agent.agentStatus}. Nothing was signed.`, true);
  const signer = palisecSigner(chainId);
  if (!signer) throw new HttpError(503, "PS_CHAIN_001", `Palisec's co-signer for ${networkLabel(chainId)} is not configured on this deployment.`, true);
  const report = await inspectAccount(chainId, account);
  if (!report.enforced) throw new HttpError(409, "PS_ACCOUNT_001", `The agent's account is not a Palisec smart account: ${report.reason}`);
  await db()`UPDATE operations SET submitted_at = coalesce(submitted_at, now()) WHERE id = ${operationId}::uuid`;
  const signature = await signer.signTypedData(safeMessageTypedData(chainId, account, digest));
  return { signer: signer.address, signature };
}

/** POST /v1/payments/x402: decides one payment and, on ALLOW, returns Palisec's signature for it. */
export async function requestPayment(agent: AgentContext, body: Record<string, unknown>, idempotencyKey: string | null) {
  const r = parsePaymentRequest(body);
  if (r.chain_id !== agent.chainId) throw new BadRequest(`chain_id must be the agent's chain (${agent.chainId})`);
  client(r.chain_id);
  const digest = permit2Digest(r.chain_id, r.payment.permit2, r.payment.spender, r.permit);
  const messageHash = safeMessageHash(r.chain_id, agent.account, digest);
  const { status, body: decision, replayed, meter } = await createOperation(
    agent,
    { request_id: r.request_id, chain_id: r.chain_id, to: r.payment.spender, value_wei: "0", data: "0x", gas_limit: 21000, deadline: r.payment.deadline },
    idempotencyKey,
    { x402_payment: r.payment, x402_record: { resource_url: r.resource_url, permit2_digest: digest, safe_message_hash: messageHash } },
  );
  const out: DecisionResponse & { x402: PaymentSignature } = {
    ...decision,
    x402: { resource: r.payment.resource, permit2_digest: digest, safe_message_hash: messageHash, typed_data: safeMessageTypedData(r.chain_id, agent.account, digest), palisec_signer: null, palisec_signature: null },
  };
  if (decision.decision === "ALLOW" && decision.operation_id) {
    const s = await cosign(agent, r.chain_id, agent.account, decision.operation_id, digest);
    out.x402.palisec_signer = s.signer;
    out.x402.palisec_signature = s.signature;
  }
  return { status, body: out, replayed, meter };
}

/** The payment a decision recorded, from its payment check; null when the operation is not a payment. */
export function recordedPayment(checks: unknown): (X402Payment & { resource_url: string; permit2_digest: Hex; safe_message_hash: Hex }) | null {
  if (!Array.isArray(checks)) return null;
  const c = checks.find((x) => x && typeof x === "object" && (x as Row).id === "payment" && (x as Row).x402);
  return c ? (c as Row).x402 : null;
}

async function loadPayment(agent: AgentContext, id: string) {
  const [row] = await db()`
    SELECT id, state, expires_at, chain_id, account, submitted_at, transaction_hash, checks FROM operations
    WHERE id = ${id}::uuid AND org_id = ${agent.orgId}::uuid AND agent_id = ${agent.agentId}::uuid`;
  const pay = row ? recordedPayment(row.checks) : null;
  if (!row || !pay) throw new HttpError(404, "PS_REQUEST_001", "No x402 payment with this id for this agent");
  return { row, pay };
}

/** POST /v1/payments/x402/{id}/signature: Palisec's signature for a payment a person approved, once. */
export async function approvedPaymentSignature(agent: AgentContext, id: string): Promise<PaymentSignature & { operation_id: string }> {
  const { row, pay } = await loadPayment(agent, id);
  const state = effectiveState(row.state, row.expires_at);
  if (state !== "approved" && state !== "authorized") throw new HttpError(409, "PS_AUTH_002", `Only an allowed or approved payment can be co-signed; this one is ${state}.`);
  const chainId = Number(row.chain_id);
  const account = getAddress(row.account);
  const digest = permit2Digest(chainId, pay.permit2, pay.spender, {
    permit: { permitted: { token: pay.token, amount: pay.amount }, nonce: pay.nonce, deadline: String(pay.deadline) },
    payment: { merchant: pay.merchant, amountOut: pay.amount_out, fee: pay.fee, resource: pay.resource },
  });
  if (digest !== pay.permit2_digest) throw new HttpError(409, "PS_STATE_001", "The recorded payment does not match its digest. Nothing was signed.");
  const s = await cosign(agent, chainId, account, row.id, digest);
  return { operation_id: row.id, resource: pay.resource, permit2_digest: digest, safe_message_hash: safeMessageHash(chainId, account, digest), typed_data: safeMessageTypedData(chainId, account, digest), palisec_signer: s.signer, palisec_signature: s.signature };
}

/**
 * POST /v1/payments/x402/{id}/settled: records the settlement transaction of a co-signed payment once the chain shows
 * it: sent to Tender's settlement contract, successful, and moving the payment's token out of the account.
 */
export async function recordSettlement(agent: AgentContext, id: string, body: Record<string, unknown>) {
  only(body, "", ["transaction_hash"]);
  if (typeof body.transaction_hash !== "string" || !isHash(body.transaction_hash)) throw new BadRequest("transaction_hash must be a 32-byte hex hash");
  const hash = body.transaction_hash as Hex;
  const { row, pay } = await loadPayment(agent, id);
  if (!row.submitted_at) throw new HttpError(409, "PS_AUTH_002", "This payment was never co-signed.");
  if (row.transaction_hash) return getOperation(agent.orgId, row.id, agent.agentId);
  const c = client(Number(row.chain_id));
  const [tx, receipt] = await Promise.all([c.getTransaction({ hash }), c.getTransactionReceipt({ hash })]).catch(() => {
    throw new HttpError(409, "PS_CHAIN_001", "That transaction could not be read from the chain yet.", true);
  });
  // The transaction must be settle() on Tender's settlement contract for exactly this payment: same payer, permit
  // (token, amount, nonce, deadline) and witness (merchant, amounts, fee, resource).
  let args: readonly unknown[] | undefined;
  try {
    ({ args } = decodeFunctionData({ abi: SETTLE_ABI, data: tx.input }));
  } catch {
    args = undefined;
  }
  const [permit, payer, payment] = (args ?? []) as [
    { permitted: { token: Address; amount: bigint }; nonce: bigint; deadline: bigint } | undefined,
    Address | undefined,
    { merchant: Address; amountOut: bigint; fee: bigint; resource: Hex } | undefined,
  ];
  const same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();
  const matches =
    !!permit && !!payment && same(payer, String(row.account)) && same(permit.permitted.token, pay.token) && permit.permitted.amount === BigInt(pay.amount) &&
    permit.nonce === BigInt(pay.nonce) && permit.deadline === BigInt(pay.deadline) && same(payment.merchant, pay.merchant) &&
    payment.amountOut === BigInt(pay.amount_out) && payment.fee === BigInt(pay.fee) && same(payment.resource, pay.resource);
  if (tx.to?.toLowerCase() !== TENDER.settlement.toLowerCase() || receipt.status !== "success" || !matches)
    throw new HttpError(409, "PS_REQUEST_001", "That transaction is not the settlement of this payment from this account.");
  // One settlement records one payment.
  const [taken] = await db()`SELECT id FROM operations WHERE lower(transaction_hash) = lower(${hash}) AND id <> ${row.id}::uuid LIMIT 1`;
  if (taken) throw new HttpError(409, "PS_REQUEST_001", "That transaction is already recorded for another operation.");
  await db()`UPDATE operations SET transaction_hash = ${hash}, executed_at = now(), execution_success = true WHERE id = ${row.id}::uuid AND transaction_hash IS NULL`;
  return getOperation(agent.orgId, row.id, agent.agentId);
}
