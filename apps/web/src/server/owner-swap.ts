import "server-only";
import { createPublicClient, decodeAbiParameters, encodeFunctionData, getAddress, isAddress, isHash, keccak256, type Address, type Hex } from "viem";
import type { OwnerSwapRead, Policy } from "@palisec/policy-schema";
import { SAFE_ABI } from "@/lib/safe-op";
import {
  DELAY_MARGIN_SECONDS,
  SENTINEL_OWNERS,
  SWAP_OWNER_ABI,
  TIMELOCK_ABI,
  TIMELOCK_CREATION_CODE,
  TIMELOCK_ROLES,
  TIMELOCK_RUNTIME_HASH,
  TIMELOCK_VERSION,
} from "@/lib/timelock";
import { networkLabel, type NetworkId } from "@/lib/networks";
import type { AgentContext, MemberContext } from "./access";
import { chainEnabled, chainTransport } from "./config";
import { db } from "./db";
import { BadRequest, HttpError, logEvent } from "./http";
import { randomHex } from "./tokens";
import { createOperation } from "./operations";
import { recoveryOwner } from "./public-treasury";
import { palisecSigner } from "./smart-accounts";

/*
 * Making an account fully bound. A Palisec account is a Safe whose owners are the agent's key, Palisec's co-signer and a
 * recovery key, with a threshold of 2: the two keys together can sign without Palisec. Replacing the recovery key with
 * a timelock whose delay outlasts the treasury lock closes that path. Owner changes are denied (PS_SAFE_001); the one
 * exception is this swap, to a timelock every fact of which is read from the chain here and checked by both engines.
 * On ALLOW, Palisec co-signs exactly that Safe transaction once; the recovery key signs it too and sends it.
 */

const ZERO = "0x0000000000000000000000000000000000000000";
const SAFE_EXTRA = [
  { type: "function", name: "nonce", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;
const SAFE_TX_TYPES = {
  SafeTx: [
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "data", type: "bytes" },
    { name: "operation", type: "uint8" },
    { name: "safeTxGas", type: "uint256" },
    { name: "baseGas", type: "uint256" },
    { name: "gasPrice", type: "uint256" },
    { name: "gasToken", type: "address" },
    { name: "refundReceiver", type: "address" },
    { name: "nonce", type: "uint256" },
  ],
} as const;

function client(chainId: number) {
  if (!chainEnabled(chainId)) throw new HttpError(409, "PS_CHAIN_001", `${networkLabel(chainId)} is not enabled on this deployment.`);
  return createPublicClient({ transport: chainTransport(chainId as NetworkId) });
}

const lowerAll = (a: readonly string[]) => a.map((x) => x.toLowerCase());

/**
 * What the chain shows about replacing `oldOwner` with `newOwner`, or null when anything could not be read (the engines
 * then fail closed). The timelock's roles come from its own deployment transaction (it must be deployed directly with
 * exactly the known creation code), confirmed with current reads. While less time than the minimum delay has passed
 * since deployment, no scheduled operation can have run, so the constructor's roles are still the only ones; after
 * that, admin holders cannot be shown and the read says so (null).
 */
export async function readOwnerSwap(chainId: number, oldOwner: Address, newOwner: Address, deployTx: Hex | null): Promise<OwnerSwapRead | null> {
  const c = client(chainId);
  const cosigner = palisecSigner(chainId)?.address.toLowerCase() ?? null;
  try {
    const [oldCode, newCode, block] = await Promise.all([c.getCode({ address: oldOwner }), c.getCode({ address: newOwner }), c.getBlock()]);
    const now = Number(block.timestamp);
    const role: OwnerSwapRead["old_owner_role"] = oldOwner.toLowerCase() === cosigner ? "palisec" : oldCode && oldCode !== "0x" ? "contract" : "key";
    const base: OwnerSwapRead = {
      observed_at: Math.floor(Date.now() / 1000),
      old_owner: oldOwner.toLowerCase(),
      old_owner_role: role,
      new_owner: newOwner.toLowerCase(),
      new_owner_has_code: !!newCode && newCode !== "0x",
      code_known: false,
      min_delay_seconds: 0,
      admins: null,
      proposers: [],
      cancellers: [],
      executor_open: false,
    };
    if (!base.new_owner_has_code || keccak256(newCode!) !== TIMELOCK_RUNTIME_HASH || !deployTx) return base;
    const [tx, receipt] = await Promise.all([c.getTransaction({ hash: deployTx }), c.getTransactionReceipt({ hash: deployTx })]);
    const input = tx.input.toLowerCase();
    if (tx.to !== null || receipt.status !== "success" || receipt.contractAddress?.toLowerCase() !== newOwner.toLowerCase() || !input.startsWith(TIMELOCK_CREATION_CODE.toLowerCase()))
      return base;
    const [minDelayArg, proposers, executors, admin] = decodeAbiParameters(
      [{ type: "uint256" }, { type: "address[]" }, { type: "address[]" }, { type: "address" }],
      `0x${input.slice(TIMELOCK_CREATION_CODE.length)}`,
    );
    const deployed = await c.getBlock({ blockNumber: receipt.blockNumber });
    const delay = Number(await c.readContract({ address: newOwner, abi: TIMELOCK_ABI, functionName: "getMinDelay" }));
    const has = (r: Hex, a: Address) => c.readContract({ address: newOwner, abi: TIMELOCK_ABI, functionName: "hasRole", args: [r, a] });
    // Nothing scheduled can have run yet: the delay (as set at deployment, and now) has not passed since deployment.
    const settled = now - Number(deployed.timestamp) < Math.min(delay, Number(minDelayArg));
    const proposing = await Promise.all(proposers.map(async (p) => ({ p, proposer: await has(TIMELOCK_ROLES.proposer, p), canceller: await has(TIMELOCK_ROLES.canceller, p) })));
    const open = executors.some((e) => e.toLowerCase() === ZERO) && (await has(TIMELOCK_ROLES.executor, ZERO));
    return {
      ...base,
      code_known: true,
      min_delay_seconds: delay,
      admins: settled ? (admin.toLowerCase() === ZERO ? [] : [admin.toLowerCase()]) : null,
      proposers: settled ? lowerAll(proposing.filter((x) => x.proposer).map((x) => x.p)) : [],
      cancellers: settled ? lowerAll(proposing.filter((x) => x.canceller).map((x) => x.p)) : [],
      executor_open: open,
    };
  } catch (e) {
    logEvent("warn", "owner_swap.read_failed", { chain_id: chainId, message: e instanceof Error ? e.message.slice(0, 160) : "error" });
    return null;
  }
}

/** The agent that decides for this account in the organization (its newest, not revoked), with what the decision needs. */
async function deciderFor(orgId: string, chainId: number, account: Address): Promise<AgentContext & { policy: Policy | null }> {
  const [r] = await db()`
    SELECT a.id, a.name, a.status, a.chain_id, a.account, a.policy_id, a.recovery_workflow_id, o.emergency_stop, pv.document
    FROM agents a JOIN organizations o ON o.id = a.org_id
      LEFT JOIN policies p ON p.id = a.policy_id AND p.disabled_at IS NULL
      LEFT JOIN policy_versions pv ON pv.policy_id = p.id AND pv.version = p.active_version
    WHERE a.org_id = ${orgId}::uuid AND a.chain_id = ${chainId} AND lower(a.account) = ${account.toLowerCase()} AND a.status <> 'revoked' AND a.policy_id IS NOT NULL
    ORDER BY (pv.document->'treasury_guard'->>'enabled' = 'true') DESC NULLS LAST, a.created_at DESC LIMIT 1`;
  if (!r) throw new HttpError(409, "PS_POLICY_001", "No agent with a policy protects this account in this organization.");
  return {
    credentialId: "",
    scopes: [],
    agentId: r.id,
    orgId,
    agentName: r.name,
    agentStatus: r.status,
    chainId: Number(r.chain_id),
    account: getAddress(r.account),
    policyId: r.policy_id,
    emergencyStop: r.emergency_stop,
    recoveryWorkflowId: r.recovery_workflow_id ?? null,
    policy: (r.document as Policy | null) ?? null,
  };
}

function lockOf(policy: Policy | null) {
  return policy?.treasury_guard?.enabled === true ? policy.treasury_guard.locked_until : 0;
}

/** Status for the console: who can sign without Palisec, the lock, and the delay a new timelock should have. */
export async function bindingStatus(m: MemberContext, chainId: number, raw: string) {
  if (!isAddress(raw, { strict: false })) throw new BadRequest("address must be a 20-byte hex address");
  const account = getAddress(raw);
  const d = await deciderFor(m.orgId, chainId, account);
  const lockedUntil = lockOf(d.policy);
  const now = Math.floor(Date.now() / 1000);
  const recovery = await recoveryOwner(account, lockedUntil, chainId);
  return {
    account,
    chain_id: chainId,
    agent_id: d.agentId,
    locked_until: lockedUntil || null,
    seconds_left: Math.max(0, lockedUntil - now),
    suggested_delay_seconds: Math.max(0, lockedUntil - now) + DELAY_MARGIN_SECONDS,
    recovery,
    timelock: { version: TIMELOCK_VERSION, creation_code: TIMELOCK_CREATION_CODE },
  };
}

/**
 * Decides a swap of `oldOwner` for `newOwner` (deployed by `deployTx`) through the account's agent and policy, records
 * the decision, and on ALLOW returns Palisec's signature over exactly that Safe transaction, given once.
 */
export async function requestOwnerSwap(m: MemberContext, chainId: number, raw: string, body: Record<string, unknown>) {
  if (body.confirm !== true) throw new BadRequest("confirm must be true");
  const parse = (v: unknown, what: string) => {
    if (typeof v !== "string" || !isAddress(v, { strict: false })) throw new BadRequest(`${what} must be a 20-byte hex address`);
    return getAddress(v);
  };
  if (!isAddress(raw, { strict: false })) throw new BadRequest("address must be a 20-byte hex address");
  const account = getAddress(raw);
  const oldOwner = parse(body.old_owner, "old_owner");
  // Only the owner being replaced asks: it signs the Safe transaction too, and becomes the timelock's only proposer.
  if (oldOwner.toLowerCase() !== m.user.address.toLowerCase())
    throw new HttpError(403, "PS_AUTH_001", "Sign in with the owner being replaced (the recovery owner's wallet) to make the account fully bound.");
  const newOwner = parse(body.new_owner, "new_owner");
  const deployTx = typeof body.timelock_deploy_tx === "string" && isHash(body.timelock_deploy_tx) ? (body.timelock_deploy_tx as Hex) : null;
  const c = client(chainId);
  const signer = palisecSigner(chainId);
  if (!signer) throw new HttpError(409, "PS_CHAIN_001", "Palisec's co-signer is not configured for this network.");
  const owners = await c.readContract({ address: account, abi: SAFE_ABI, functionName: "getOwners" }).catch(() => null);
  if (!owners) throw new HttpError(503, "PS_CHAIN_001", "The account's owners could not be read.", true);
  const i = owners.findIndex((o) => o.toLowerCase() === oldOwner.toLowerCase());
  if (i < 0) throw new BadRequest("old_owner is not an owner of this account");
  const prev = i === 0 ? SENTINEL_OWNERS : owners[i - 1]!;
  const data = encodeFunctionData({ abi: SWAP_OWNER_ABI, functionName: "swapOwner", args: [prev, oldOwner, newOwner] });
  const d = await deciderFor(m.orgId, chainId, account);
  const read = await readOwnerSwap(chainId, oldOwner, newOwner, deployTx);
  const now = Math.floor(Date.now() / 1000);
  const { body: decision } = await createOperation(
    d,
    { request_id: `owner_swap_${randomHex(8)}`, chain_id: chainId, to: account, value_wei: "0", data, gas_limit: 200_000, deadline: now + 300 },
    null,
    { owner_swap: read },
  );
  if (decision.decision !== "ALLOW" || !decision.operation_id) return { ...decision, safe_tx: null, palisec_signature: null };
  // One signature per decision: claimed in the same statement that checks nothing was signed for it yet.
  const [claimed] = await db()`UPDATE operations SET submitted_at = now() WHERE id = ${decision.operation_id}::uuid AND submitted_at IS NULL RETURNING id`;
  if (!claimed) throw new HttpError(409, "PS_REPLAY_001", "This decision was already co-signed.");
  const nonce = await c.readContract({ address: account, abi: SAFE_EXTRA, functionName: "nonce" });
  const safeTx = { to: account, value: 0n, data, operation: 0, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: ZERO, refundReceiver: ZERO, nonce } as const;
  const signature = await signer.signTypedData({ domain: { chainId, verifyingContract: account }, types: SAFE_TX_TYPES, primaryType: "SafeTx", message: safeTx });
  return {
    ...decision,
    safe_tx: { ...safeTx, value: "0", safeTxGas: "0", baseGas: "0", gasPrice: "0", nonce: nonce.toString() },
    palisec_signer: signer.address,
    palisec_signature: signature,
  };
}

/** Records the transaction that executed a co-signed owner swap, once the chain shows the new owner in place. */
export async function recordOwnerSwap(m: MemberContext, chainId: number, raw: string, id: string, body: Record<string, unknown>) {
  if (!isAddress(raw, { strict: false })) throw new BadRequest("address must be a 20-byte hex address");
  const account = getAddress(raw);
  if (typeof body.transaction_hash !== "string" || !isHash(body.transaction_hash)) throw new BadRequest("transaction_hash must be a 32-byte hex hash");
  const hash = body.transaction_hash as Hex;
  const [op] = await db()`
    SELECT id, data FROM operations WHERE id = ${id}::uuid AND org_id = ${m.orgId}::uuid AND lower(account) = ${account.toLowerCase()}
      AND decision = 'ALLOW' AND submitted_at IS NOT NULL AND request_id LIKE 'owner_swap_%'`;
  if (!op) throw new HttpError(404, "PS_REQUEST_001", "No co-signed owner swap with this id for this account");
  const c = client(chainId);
  const [tx, receipt, owners] = await Promise.all([
    c.getTransaction({ hash }),
    c.getTransactionReceipt({ hash }),
    c.readContract({ address: account, abi: SAFE_ABI, functionName: "getOwners" }),
  ]);
  const newOwner = `0x${String(op.data).slice(-40)}`.toLowerCase();
  if (tx.to?.toLowerCase() !== account.toLowerCase() || receipt.status !== "success" || !owners.some((o) => o.toLowerCase() === newOwner))
    throw new HttpError(409, "PS_REQUEST_001", "That transaction did not put the new owner in place on this account.");
  await db()`UPDATE operations SET transaction_hash = ${hash}, executed_at = now(), execution_success = true WHERE id = ${id}::uuid AND transaction_hash IS NULL`;
  return bindingStatus(m, chainId, account);
}
