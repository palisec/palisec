#!/usr/bin/env node
/**
 * x402 payments from a Palisec Safe through Tender, end to end, on a fresh demo account. The demo's recovery owner is a
 * fresh key that signs in to its own organization; it creates the Safe (agent key, Palisec co-signer, recovery key;
 * 2 of 3) and a policy with payments on (USDG only, the API's merchant only, small caps). Then, with the TypeScript
 * SDK: the capped Permit2 approval (and one above the cap, refused), refusals for a merchant not on the list and an
 * amount above the per-payment maximum, and a paid request to Tender's own paid endpoint, settled on chain. Keys and
 * state stay outside the repository; keys are never printed. Stages that send a transaction need --send.
 *
 *   keys · safe · policy · fund · approve · refuse · pay      (STATE=<path> BASE_URL=… RPC_URL=… [--send])
 *
 * With FORK=1 the RPC is a local fork of Robinhood Chain mainnet: keys and the Safe are funded there for free, the
 * approval Palisec allowed is sent by the owners' keys (a fork has no bundler), and a local stand-in for the paid API
 * settles through Tender's real settlement contract on the fork, as Tender's relayer.
 */
import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { concatHex, createPublicClient, createWalletClient, encodeFunctionData, erc20Abi, formatEther, formatUnits, getAddress, http, parseAbi, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createPalisec } from "../../../packages/sdk/dist/index.js";
import { payX402, permit2ApprovalData, TENDER } from "../../../packages/sdk/dist/x402.js";

const BASE = (process.env.BASE_URL ?? "https://palisec.tech").replace(/\/+$/, "");
const RPC = process.env.RPC_URL ?? "https://rpc.mainnet.chain.robinhood.com";
const FORK = process.env.FORK === "1";
const EXPLORER = "https://robinhoodchain.blockscout.com";
const STATE = process.env.STATE;
if (!STATE) throw new Error("STATE=<path to a state file outside the repository> is required");
const TENDER_API = "https://facilitator.paywithtender.com/api/gas";
const RELAYER = "0xf2Bda712Ea0a663058212Ee191192A30355CC7c2";
const FACTORY = "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67";
const SINGLETON = "0x41675C099F32341bf84BFc5382aF534df5C7461a";
const MODULE = "0x75cf11467937ce3F2f357CE24ffc3DBF8fD5c226";
const MODULE_SETUP = "0x2dd68b007B46fBe91B9A7c3EDa5A7a1063cB5b47";
const ZERO = "0x0000000000000000000000000000000000000000";
const NOT_LISTED = "0x000000000000000000000000000000000000dEaD";
const ALLOWANCE = 1_000_000n; // the policy's cap: $1 left approved to Permit2
const APPROVE = 990_000n; // 0.99 USDG: under the cap even when USDG trades a little above $1
const FUND_USDG = 50_000n; // $0.05 of USDG in the demo Safe

const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
const save = () => writeFileSync(STATE, JSON.stringify(state, null, 2));
if (!state.recovery_key) {
  state.recovery_key = generatePrivateKey();
  state.agent_key = generatePrivateKey();
  save();
}
const recovery = privateKeyToAccount(state.recovery_key);
const agentKey = privateKeyToAccount(state.agent_key);
const [stage] = process.argv.slice(2).filter((a) => a !== "--send");
const SEND = process.argv.includes("--send");
const chain = { id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC) });
const wallet = createWalletClient({ account: recovery, chain, transport: http(RPC) });
const utc = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");
const txUrl = (h) => (FORK ? `fork:${h}` : `${EXPLORER}/tx/${h}`);
const proof = (state.proof ??= {});
const needSend = (what) => {
  if (SEND) return true;
  console.log(`${utc()}  preview: ${what}. Nothing sent; add --send to send it.`);
  return false;
};

async function call(method, path, { cookie, body } = {}) {
  const h = { origin: new URL(BASE).origin };
  if (body !== undefined) h["content-type"] = "application/json";
  if (cookie) h.cookie = cookie;
  const res = await fetch(`${BASE}/api/v1${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => ({})), headers: res.headers };
}
async function signIn() {
  const c = await call("POST", "/auth/challenges", { body: { address: recovery.address, chain_id: 4663 } });
  const v = await call("POST", "/auth/verify", { body: { nonce: c.body.nonce, signature: await recovery.signMessage({ message: c.body.message }) } });
  if (v.status !== 200) throw new Error(`sign-in ${v.status}`);
  return (v.headers.get("set-cookie") ?? "").split(";")[0];
}
const palisec = () => createPalisec({ apiKey: state.api_key, baseUrl: `${BASE}/api/v1`, maxRetries: 0 });
const SAFE_SETUP = parseAbi(["function setup(address[] _owners, uint256 _threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)"]);
const FACTORY_ABI = parseAbi(["function createProxyWithNonce(address _singleton, bytes initializer, uint256 saltNonce) returns (address proxy)"]);
const SAFE_READ = parseAbi(["function nonce() view returns (uint256)"]);
const EXEC = parseAbi(["function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)"]);
const SAFE_TX_TYPES = {
  SafeTx: [
    { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" }, { name: "operation", type: "uint8" },
    { name: "safeTxGas", type: "uint256" }, { name: "baseGas", type: "uint256" }, { name: "gasPrice", type: "uint256" },
    { name: "gasToken", type: "address" }, { name: "refundReceiver", type: "address" }, { name: "nonce", type: "uint256" },
  ],
};
const SETTLE = parseAbi([
  "struct TokenPermissions { address token; uint256 amount; }",
  "struct PermitTransferFrom { TokenPermissions permitted; uint256 nonce; uint256 deadline; }",
  "struct Payment { address merchant; uint256 amountOut; uint256 fee; bytes32 resource; }",
  "function settle(PermitTransferFrom permit, address payer, Payment payment, bytes signature, address router, bytes swapData) returns (uint256)",
]);
const safeInit = (cosigner) =>
  encodeFunctionData({
    abi: SAFE_SETUP,
    functionName: "setup",
    args: [[agentKey.address, cosigner, recovery.address], 2n, MODULE_SETUP, encodeFunctionData({ abi: parseAbi(["function enableModules(address[] modules)"]), functionName: "enableModules", args: [[MODULE]] }), MODULE, ZERO, 0n, ZERO],
  });
const usdgOf = (a) => pub.readContract({ address: TENDER.usdg, abi: erc20Abi, functionName: "balanceOf", args: [a] });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");

/** The paid API's requirements: Tender's own paid endpoint (its merchant and price). */
async function tenderRequirements() {
  const r = await fetch(TENDER_API);
  if (r.status !== 402) throw new Error(`expected 402 from Tender, got ${r.status}`);
  const h = r.headers.get("payment-required");
  const req = h ? JSON.parse(Buffer.from(h, "base64").toString("utf8")) : await r.json();
  const opt = req.accepts.find((a) => a.scheme === "tender-swap");
  if (!opt) throw new Error("Tender's endpoint offers no tender-swap option");
  return { required: req, option: opt };
}

/** Fork only: Tender's paid endpoint, played locally; settlement goes through Tender's real contract as its relayer. */
async function standIn(option) {
  const server = createServer(async (rq, rs) => {
    const port = server.address().port;
    const url = `http://127.0.0.1:${port}/api/gas`;
    const accepted = { ...option, extra: { ...option.extra, facilitator: `http://127.0.0.1:${port}` } };
    if (rq.method === "POST" && rq.url === "/quote") {
      rs.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ fee: "2000", maxAmountIn: String(BigInt(option.amount) + 2000n), settlement: TENDER.settlement, expiresAt: 0 }));
      return;
    }
    const pay = rq.headers["payment-signature"];
    if (!pay) {
      rs.writeHead(402, { "payment-required": b64({ x402Version: 2, resource: { url }, accepts: [accepted] }) }).end("{}");
      return;
    }
    try {
      const p = JSON.parse(Buffer.from(String(pay), "base64").toString("utf8")).payload;
      await pub.request({ method: "anvil_impersonateAccount", params: [RELAYER] });
      await pub.request({ method: "anvil_setBalance", params: [RELAYER, `0x${parseEther("1").toString(16)}`] });
      const relayer = createWalletClient({ account: RELAYER, chain, transport: http(RPC) });
      const { request } = await pub.simulateContract({
        account: RELAYER,
        address: TENDER.settlement,
        abi: SETTLE,
        functionName: "settle",
        args: [
          { permitted: { token: p.permit.permitted.token, amount: BigInt(p.permit.permitted.amount) }, nonce: BigInt(p.permit.nonce), deadline: BigInt(p.permit.deadline) },
          p.payer,
          { merchant: p.payment.merchant, amountOut: BigInt(p.payment.amountOut), fee: BigInt(p.payment.fee), resource: p.payment.resource },
          p.signature,
          ZERO,
          "0x",
        ],
      });
      const hash = await relayer.writeContract(request);
      const r = await pub.waitForTransactionReceipt({ hash });
      rs.writeHead(200, { "payment-response": b64({ success: r.status === "success", transaction: hash, network: "eip155:4663" }) }).end(JSON.stringify({ paid: r.status }));
    } catch (e) {
      rs.writeHead(402).end(JSON.stringify({ error: String(e.shortMessage ?? e.message).slice(0, 300) }));
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, url: `http://127.0.0.1:${server.address().port}/api/gas` };
}

if (stage === "keys") {
  const cfg = await call("GET", "/smart-accounts?chain_id=4663", { cookie: await signIn() });
  state.cosigner = cfg.body.palisec_signer;
  state.salt ??= String(Date.now());
  const { result } = await pub.simulateContract({ account: recovery, address: FACTORY, abi: FACTORY_ABI, functionName: "createProxyWithNonce", args: [SINGLETON, safeInit(state.cosigner), BigInt(state.salt)] });
  state.safe = result;
  save();
  if (FORK) await pub.request({ method: "anvil_setBalance", params: [recovery.address, `0x${parseEther("1").toString(16)}`] });
  console.log(`recovery ${recovery.address}: ${formatEther(await pub.getBalance({ address: recovery.address }))} ETH · agent key ${agentKey.address} · co-signer ${state.cosigner} · Safe ${state.safe}`);
} else if (stage === "safe") {
  if (!needSend(`create the Safe ${state.safe} (agent key, Palisec co-signer, recovery key; 2 of 3)`)) process.exit(0);
  const hash = await wallet.writeContract({ address: FACTORY, abi: FACTORY_ABI, functionName: "createProxyWithNonce", args: [SINGLETON, safeInit(state.cosigner), BigInt(state.salt)] });
  await pub.waitForTransactionReceipt({ hash });
  proof.safe = { at: utc(), tx: txUrl(hash) };
  save();
  console.log(`${utc()}  Safe ${state.safe}: ${txUrl(hash)}`);
} else if (stage === "policy") {
  const { option } = await tenderRequirements();
  const cookie = await signIn();
  const p = await call("POST", "/policies", { cookie, body: { name: "x402 payments demo", policy_key: "x402_payments_demo", chain_id: 4663, account: state.safe } });
  if (!p.body.id) throw new Error(JSON.stringify(p.body));
  const doc = {
    ...p.body.draft,
    schema_version: "1.9",
    token_spend: undefined,
    limits: { ...p.body.draft.limits, max_transaction_value_wei: "0", hourly_budget_usd_micros: "5000000", max_price_age_seconds: 120 },
    cooldowns: { identical_calldata_seconds: 0, identical_intent_seconds: 0 },
    contracts: { default: "deny", allowlist: [], denylist: [] },
    human_approval: { usd_threshold_micros: "5000000", require_for_unknown_methods: false },
    x402_payments: {
      enabled: true, rail: "tender", tokens: [TENDER.usdg], merchants: [getAddress(option.payTo)],
      max_payment_usd_micros: "50000", review_above_usd_micros: "1000000", max_fee_usd_micros: "50000", max_deadline_seconds: 300,
      max_allowance_usd_micros: ALLOWANCE.toString(),
    },
  };
  const s = await call("PUT", `/policies/${p.body.id}`, { cookie, body: { document: doc } });
  if (s.body.draft_errors?.length) throw new Error(JSON.stringify(s.body.draft_errors));
  const a = await call("POST", `/policies/${p.body.id}/activate`, { cookie, body: { confirm: true, draft_hash: s.body.draft_hash } });
  if (a.status !== 200) throw new Error(`activate ${a.status} ${JSON.stringify(a.body).slice(0, 300)}`);
  const ag = await call("POST", "/agents", { cookie, body: { name: "x402 payments demo agent", chain_id: 4663, account: state.safe, policy_id: p.body.id } });
  const k = await call("POST", `/agents/${ag.body.id}/credentials`, { cookie, body: { label: "x402 payments demo" } });
  if (!k.body.secret) throw new Error(`credential ${k.status}`);
  Object.assign(state, { policy_id: p.body.id, agent_id: ag.body.id, api_key: k.body.secret, merchant: getAddress(option.payTo) });
  proof.policy = { at: utc(), merchant: state.merchant, price_usdg_units: option.amount, rule: doc.x402_payments };
  save();
  console.log(`${utc()}  policy active with x402 payments; agent ${ag.body.id} (${ag.body.status}); merchant ${state.merchant}, price ${option.amount} USDG units`);
} else if (stage === "fund") {
  if (FORK) {
    // The loss demo Safe holds USDG on mainnet; on the fork it sends some to the new demo Safe for free.
    const holder = "0x667729a0E035332F63e69626CD7A97863C49fD77";
    await pub.request({ method: "anvil_impersonateAccount", params: [holder] });
    await pub.request({ method: "anvil_setBalance", params: [holder, `0x${parseEther("1").toString(16)}`] });
    const w = createWalletClient({ account: holder, chain, transport: http(RPC) });
    await pub.waitForTransactionReceipt({ hash: await w.writeContract({ address: TENDER.usdg, abi: erc20Abi, functionName: "transfer", args: [state.safe, FUND_USDG] }) });
    await pub.request({ method: "anvil_setBalance", params: [state.safe, `0x${parseEther("0.001").toString(16)}`] });
  }
  console.log(`${utc()}  Safe ${state.safe}: ${formatUnits(await usdgOf(state.safe), 6)} USDG, ${formatEther(await pub.getBalance({ address: state.safe }))} ETH`);
} else if (stage === "approve") {
  const c = palisec();
  // Above the cap first: refused, nothing signed.
  const over = await c.authorize({ to: TENDER.usdg, data: permit2ApprovalData(ALLOWANCE * 5n), gasLimit: 80_000 });
  proof.approve_over_cap = { at: utc(), operation_id: over.operationId, decision: over.decision, reason_code: over.reasonCode, message: over.message };
  console.log(`${utc()}  approval of $5 to Permit2: ${over.decision} ${over.reasonCode ?? ""}`);
  if (!needSend("approve 0.99 USDG to Permit2 through the account")) {
    save();
    process.exit(0);
  }
  if (!FORK) {
    const { operation, execution } = await c.executeWithSmartAccount(agentKey, { to: TENDER.usdg, data: permit2ApprovalData(APPROVE), gasLimit: 80_000 });
    proof.approve = { at: utc(), operation_id: operation.operationId, decision: operation.decision, tx: execution.transactionHash ? txUrl(execution.transactionHash) : null, status: execution.status };
  } else {
    const op = await c.authorize({ to: TENDER.usdg, data: permit2ApprovalData(APPROVE), gasLimit: 80_000 });
    if (op.decision !== "ALLOW") throw new Error(`${op.reasonCode}: ${op.message}`);
    const nonce = await pub.readContract({ address: state.safe, abi: SAFE_READ, functionName: "nonce" });
    const message = { to: TENDER.usdg, value: 0n, data: permit2ApprovalData(APPROVE), operation: 0, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: ZERO, refundReceiver: ZERO, nonce };
    const sigs = await Promise.all([agentKey, recovery].map(async (k) => ({ by: k.address.toLowerCase(), sig: await k.signTypedData({ domain: { chainId: 4663, verifyingContract: state.safe }, types: SAFE_TX_TYPES, primaryType: "SafeTx", message }) })));
    sigs.sort((x, y) => (x.by < y.by ? -1 : 1));
    const hash = await wallet.sendTransaction({ to: state.safe, data: encodeFunctionData({ abi: EXEC, functionName: "execTransaction", args: [TENDER.usdg, 0n, message.data, 0, 0n, 0n, 0n, ZERO, ZERO, concatHex(sigs.map((s) => s.sig))] }) });
    await pub.waitForTransactionReceipt({ hash });
    proof.approve = { at: utc(), operation_id: op.operationId, decision: op.decision, tx: txUrl(hash), status: "executed" };
  }
  save();
  const allowance = await pub.readContract({ address: TENDER.usdg, abi: erc20Abi, functionName: "allowance", args: [state.safe, TENDER.permit2] });
  console.log(`${utc()}  approval of 0.99 USDG to Permit2: ${proof.approve.decision} → ${proof.approve.tx} · allowance now ${formatUnits(allowance, 6)} USDG`);
} else if (stage === "refuse") {
  const c = palisec();
  const { required, option } = await tenderRequirements();
  const ask = async (merchant, amount, url) =>
    c.requestPayment({
      request_id: `x402_refuse_${Date.now()}_${amount}`,
      resource_url: url,
      requirements: { scheme: "tender-swap", network: "eip155:4663", amount, asset: TENDER.usdg, pay_to: merchant },
      permit: { token: TENDER.usdg, amount: String(BigInt(amount) + 2000n), nonce: String(BigInt(Date.now()) * 1000003n), deadline: Math.floor(Date.now() / 1000) + 120 },
      payment: { merchant, amount_out: amount, fee: "2000" },
      spender: TENDER.settlement,
      permit2: TENDER.permit2,
      pay_with: TENDER.usdg,
    });
  const merchant = await ask(NOT_LISTED, option.amount, required.resource.url);
  const big = await ask(getAddress(option.payTo), "100000", required.resource.url);
  for (const [k, r] of [["refuse_merchant", merchant], ["refuse_amount", big]]) {
    proof[k] = { at: utc(), operation_id: r.operation.operationId, decision: r.operation.decision, reason_code: r.operation.reasonCode, message: r.operation.message, signed: r.signature.palisecSignature !== null };
    console.log(`${utc()}  ${k}: ${r.operation.decision} ${r.operation.reasonCode ?? ""} · co-signed: ${r.signature.palisecSignature !== null}`);
  }
  save();
} else if (stage === "pay") {
  if (!needSend("pay Tender's paid endpoint from the account (USDG, through tender-swap)")) process.exit(0);
  const before = await usdgOf(state.safe);
  let target = TENDER_API;
  let local = null;
  if (FORK) {
    local = await standIn((await tenderRequirements()).option);
    target = local.url;
  }
  try {
    const r = await payX402({ palisec: palisec(), signer: agentKey, account: state.safe }, target);
    const body = await r.response.text();
    const after = await usdgOf(state.safe);
    proof.pay = {
      at: utc(), url: FORK ? TENDER_API : target, status: r.response.status, operation_id: r.operation?.operationId ?? null, decision: r.operation?.decision ?? null,
      tx: r.transactionHash ? txUrl(r.transactionHash) : null, usdg_spent_units: (before - after).toString(), response: body.slice(0, 300),
    };
    save();
    console.log(`${utc()}  paid: HTTP ${r.response.status} · decision ${proof.pay.operation_id} ${proof.pay.decision} · ${proof.pay.tx} · ${formatUnits(before - after, 6)} USDG spent`);
  } finally {
    local?.server.close();
  }
} else {
  console.log("stages: keys | safe | policy | fund | approve | refuse | pay");
}
