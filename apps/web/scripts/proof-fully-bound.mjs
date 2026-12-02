#!/usr/bin/env node
/**
 * Making an account fully bound, end to end, on a fresh demo account with a treasury guard lock. The demo's recovery
 * owner is a fresh key that signs in to its own organization; it creates the Safe (agent key, Palisec co-signer,
 * recovery key; 2 of 3), gives it a treasury guard policy, then runs the console's flow with the same API calls:
 * a bad timelock (an admin left set) is refused, a good one is deployed, Palisec co-signs swapOwner, the recovery key
 * signs and sends it, and the public page turns to "Fully bound". Keys and state stay outside the repository; keys are
 * never printed. Stages that send a transaction need --send.
 *
 *   keys · safe · policy · before · bad · timelock · swap · after      (STATE=<path> BASE_URL=… RPC_URL=… [--send])
 *   registry · declare      publish the policy: allowlist the ERC-8511 registry v3 declare (a loosening, after the
 *                           delay), then the Safe declares Palisec there (co-signed) and Palisec publishes the policy.
 *                           REGISTRY_KEYS=<path> names Palisec's publisher and receipt signer keys (addresses only are used).
 *
 * With FORK=1 the RPC is a local fork of Robinhood Chain mainnet and the recovery key is funded there for free.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { concatHex, createPublicClient, createWalletClient, encodeAbiParameters, encodeFunctionData, formatEther, getAddress, http, parseAbi, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createPalisec } from "../../../packages/sdk/dist/index.js";
import { REGISTRY_ABI, REGISTRY_ADDRESSES } from "../../../packages/policy-enforced-accounts/dist/index.js";

const BASE = (process.env.BASE_URL ?? "https://palisec.tech").replace(/\/+$/, "");
const RPC = process.env.RPC_URL ?? "https://rpc.mainnet.chain.robinhood.com";
const FORK = process.env.FORK === "1";
const EXPLORER = "https://robinhoodchain.blockscout.com";
const STATE = process.env.STATE;
if (!STATE) throw new Error("STATE=<path to a state file outside the repository> is required");
const PALISEC = "0x1B4d04c8A67bf98BdF791EF928482bcB225d71AB";
const CURVE = "0x9f7383a2fcb30124A203D359e7a403F750a56501";
const FACTORY = "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67";
const SINGLETON = "0x41675C099F32341bf84BFc5382aF534df5C7461a";
const MODULE = "0x75cf11467937ce3F2f357CE24ffc3DBF8fD5c226";
const MODULE_SETUP = "0x2dd68b007B46fBe91B9A7c3EDa5A7a1063cB5b47";
const ZERO = "0x0000000000000000000000000000000000000000";
const LOCK_DAYS = 14;
const DELAY_MARGIN = 7 * 86400;
const CAP = (1000n * 10n ** 18n).toString();
const REGISTRY = REGISTRY_ADDRESSES[4663];
const COSIGNER = "0x628FdA166280b9E2C5E5FBD89fDDDaCe626d8ec7";
const MIN_DELAY = 900;
const SIGNER_TYPE = 1;
function declareData() {
  if (!process.env.REGISTRY_KEYS) throw new Error("REGISTRY_KEYS=<path> is required for the registry stages");
  const k = JSON.parse(readFileSync(process.env.REGISTRY_KEYS, "utf8"));
  const publisher = privateKeyToAccount(k.publisher).address;
  const receiptSigner = privateKeyToAccount(k.receipt).address;
  return encodeFunctionData({ abi: REGISTRY_ABI, functionName: "declare", args: [COSIGNER, publisher, receiptSigner, MIN_DELAY, SIGNER_TYPE] });
}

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
const SAFE_SETUP = parseAbi(["function setup(address[] _owners, uint256 _threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)"]);
const FACTORY_ABI = parseAbi(["function createProxyWithNonce(address _singleton, bytes initializer, uint256 saltNonce) returns (address proxy)"]);
const SAFE_READ = parseAbi(["function getOwners() view returns (address[])", "function nonce() view returns (uint256)"]);
const EXEC = parseAbi(["function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)"]);
const SAFE_TX_TYPES = {
  SafeTx: [
    { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" }, { name: "operation", type: "uint8" },
    { name: "safeTxGas", type: "uint256" }, { name: "baseGas", type: "uint256" }, { name: "gasPrice", type: "uint256" },
    { name: "gasToken", type: "address" }, { name: "refundReceiver", type: "address" }, { name: "nonce", type: "uint256" },
  ],
};
const safeInit = (cosigner) =>
  encodeFunctionData({
    abi: SAFE_SETUP,
    functionName: "setup",
    args: [[agentKey.address, cosigner, recovery.address], 2n, MODULE_SETUP, encodeFunctionData({ abi: parseAbi(["function enableModules(address[] modules)"]), functionName: "enableModules", args: [[MODULE]] }), MODULE, ZERO, 0n, ZERO],
  });

/** Deploys TimelockController 4.9.6 from the recovery key: proposer/canceller the recovery key, executor anyone. */
async function deployTimelock(delay, admin) {
  // The creation code the console deploys, from Palisec's own binding endpoint.
  const b = await call("GET", `/smart-accounts/${state.safe}/binding?chain_id=4663`, { cookie: await signIn() });
  const TIMELOCK = b.body.timelock?.creation_code;
  if (!TIMELOCK) throw new Error(`binding ${b.status} ${JSON.stringify(b.body).slice(0, 200)}`);
  const args = encodeAbiParameters([{ type: "uint256" }, { type: "address[]" }, { type: "address[]" }, { type: "address" }], [BigInt(delay), [recovery.address], [ZERO], admin]);
  const hash = await wallet.sendTransaction({ data: concatHex([TIMELOCK, args]) });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success" || !r.contractAddress) throw new Error("timelock deployment failed");
  return { address: getAddress(r.contractAddress), tx: hash };
}

async function requestSwap(cookie, timelock) {
  const r = await call("POST", `/smart-accounts/${state.safe}/owner-swap?chain_id=4663`, { cookie, body: { old_owner: recovery.address, new_owner: timelock.address, timelock_deploy_tx: timelock.tx, confirm: true } });
  if (r.status !== 200) throw new Error(`owner-swap ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  return r.body;
}

async function publicState() {
  const r = await call("GET", `/public/treasury/${state.safe}`);
  return { status: r.status, state: r.body.recovery?.state ?? null, explanation: r.body.recovery?.explanation ?? null };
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
  const cookie = await signIn();
  const p = await call("POST", "/policies", { cookie, body: { name: "Fully bound demo (treasury guard)", policy_key: "fully_bound_demo", chain_id: 4663, account: state.safe } });
  if (!p.body.id) throw new Error(JSON.stringify(p.body));
  const lockedUntil = Math.floor(Date.now() / 1000) + LOCK_DAYS * 86400;
  const doc = {
    ...p.body.draft,
    token_spend: undefined,
    limits: { ...p.body.draft.limits, max_transaction_value_wei: "0", hourly_budget_usd_micros: "5000000", max_price_age_seconds: 120 },
    cooldowns: { identical_calldata_seconds: 0, identical_intent_seconds: 0 },
    contracts: { default: "deny", allowlist: [{ address: CURVE, selectors: ["0xd04c6983"], require_verified_code: true }], denylist: [] },
    human_approval: { usd_threshold_micros: "5000000", require_for_unknown_methods: false },
    treasury_guard: {
      enabled: true, project_token: PALISEC.toLowerCase(), allowed_destinations: [], allowed_sell_venues: [CURVE.toLowerCase()],
      daily_sell_cap: { amount: CAP, pct_of_holdings_bps: null }, approvals: "exact_to_venues", protect_liquidity: false, lp_tokens: [], locked_until: lockedUntil,
    },
  };
  const s = await call("PUT", `/policies/${p.body.id}`, { cookie, body: { document: doc } });
  if (s.body.draft_errors?.length) throw new Error(JSON.stringify(s.body.draft_errors));
  const a = await call("POST", `/policies/${p.body.id}/activate`, { cookie, body: { confirm: true, draft_hash: s.body.draft_hash } });
  if (a.status !== 200) throw new Error(`activate ${a.status} ${JSON.stringify(a.body).slice(0, 300)}`);
  const ag = await call("POST", "/agents", { cookie, body: { name: "Fully bound demo agent", chain_id: 4663, account: state.safe, policy_id: p.body.id } });
  Object.assign(state, { policy_id: p.body.id, agent_id: ag.body.id, locked_until: lockedUntil });
  save();
  console.log(`${utc()}  policy active, agent ${ag.body.id} (${ag.body.status}), locked until ${new Date(lockedUntil * 1000).toISOString()}`);
} else if (stage === "before" || stage === "after") {
  const s = await publicState();
  proof[stage] = { at: utc(), ...s };
  save();
  console.log(`${utc()}  ${stage}: /r/${state.safe} → ${s.state}: ${s.explanation}`);
} else if (stage === "bad") {
  if (!needSend("deploy a timelock that leaves the recovery key as admin, then ask Palisec to co-sign the swap to it")) process.exit(0);
  const left = state.locked_until - Math.floor(Date.now() / 1000);
  const t = await deployTimelock(left + DELAY_MARGIN, recovery.address);
  const r = await requestSwap(await signIn(), t);
  proof.bad = { at: utc(), timelock: t.address, deploy_tx: txUrl(t.tx), operation_id: r.operation_id, decision: r.decision, reason_code: r.reason_code, message: r.message, signed: r.palisec_signature !== null };
  save();
  console.log(`${utc()}  bad timelock ${t.address}: ${r.decision} ${r.reason_code ?? ""} · decision ${r.operation_id} · co-signed: ${r.palisec_signature !== null}`);
} else if (stage === "timelock") {
  if (!needSend("deploy the timelock (delay: time left on the lock plus 7 days; proposer and canceller the recovery key; executor anyone; no admin)")) process.exit(0);
  const left = state.locked_until - Math.floor(Date.now() / 1000);
  const t = await deployTimelock(left + DELAY_MARGIN, ZERO);
  Object.assign(state, { timelock: t.address, timelock_tx: t.tx });
  proof.timelock = { at: utc(), address: t.address, delay_seconds: left + DELAY_MARGIN, deploy_tx: txUrl(t.tx) };
  save();
  console.log(`${utc()}  timelock ${t.address}: ${txUrl(t.tx)}`);
} else if (stage === "swap") {
  if (!needSend("ask Palisec to co-sign swapOwner(recovery key → timelock), sign it with the recovery key and send it")) process.exit(0);
  const cookie = await signIn();
  const r = await requestSwap(cookie, { address: state.timelock, tx: state.timelock_tx });
  if (r.decision !== "ALLOW") throw new Error(`${r.reason_code}: ${r.message}`);
  const t = r.safe_tx;
  const message = { ...t, value: 0n, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, nonce: BigInt(t.nonce) };
  const mine = await recovery.signTypedData({ domain: { chainId: 4663, verifyingContract: state.safe }, types: SAFE_TX_TYPES, primaryType: "SafeTx", message });
  const sigs = [{ by: recovery.address.toLowerCase(), sig: mine }, { by: r.palisec_signer.toLowerCase(), sig: r.palisec_signature }].sort((x, y) => (x.by < y.by ? -1 : 1));
  const hash = await wallet.sendTransaction({
    to: state.safe,
    data: encodeFunctionData({ abi: EXEC, functionName: "execTransaction", args: [t.to, 0n, t.data, t.operation, 0n, 0n, 0n, t.gasToken, t.refundReceiver, concatHex(sigs.map((s) => s.sig))] }),
  });
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error("execTransaction reverted");
  const done = await call("POST", `/smart-accounts/${state.safe}/owner-swap/${r.operation_id}/executed?chain_id=4663`, { cookie, body: { transaction_hash: hash } });
  const owners = await pub.readContract({ address: state.safe, abi: SAFE_READ, functionName: "getOwners" });
  proof.swap = { at: utc(), operation_id: r.operation_id, decision: r.decision, tx: txUrl(hash), owners, status_after: done.body.recovery?.state ?? null };
  save();
  console.log(`${utc()}  swap: decision ${r.operation_id} ${r.decision} → ${txUrl(hash)} · owners ${owners.join(", ")} · ${done.body.recovery?.state}`);
} else if (stage === "registry") {
  const cookie = await signIn();
  const p = await call("GET", `/policies/${state.policy_id}`, { cookie });
  const doc = JSON.parse(JSON.stringify(p.body.active_document));
  const selector = declareData().slice(0, 10);
  if (!doc.contracts.allowlist.some((a) => a.address.toLowerCase() === REGISTRY.toLowerCase())) doc.contracts.allowlist.push({ address: REGISTRY, selectors: [selector], require_verified_code: true });
  delete doc.status;
  delete doc.version;
  const s = await call("PUT", `/policies/${state.policy_id}`, { cookie, body: { document: doc } });
  if (s.body.draft_errors?.length || !s.body.draft_hash) throw new Error(JSON.stringify(s.body).slice(0, 300));
  const a = await call("POST", `/policies/${state.policy_id}/activate`, { cookie, body: { confirm: true, draft_hash: s.body.draft_hash } });
  proof.registry = { at: utc(), state: a.body.state ?? a.body.outcome ?? null, effective_at: a.body.effective_at ?? null };
  save();
  console.log(`${utc()}  registry declare allowlisted: ${a.status} ${JSON.stringify(proof.registry)}`);
} else if (stage === "declare") {
  if (!needSend("the Safe declares Palisec on the ERC-8511 registry v3 (co-signed, gas from the Safe), then Palisec publishes the policy")) process.exit(0);
  if (!state.api_key) {
    const k = await call("POST", `/agents/${state.agent_id}/credentials`, { cookie: await signIn(), body: { label: "registry declare" } });
    if (!k.body.secret) throw new Error(`credential ${k.status}`);
    state.api_key = k.body.secret;
    save();
  }
  const c = createPalisec({ apiKey: state.api_key, baseUrl: `${BASE}/api/v1`, maxRetries: 0 });
  const { operation, execution } = await c.executeWithSmartAccount(agentKey, { to: REGISTRY, data: declareData(), gasLimit: 250_000 });
  let ex = execution;
  const until = Date.now() + 180_000;
  while (ex.status === "submitted" && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 3000));
    ex = await c.getExecution(operation.operationId);
  }
  const r = await call("POST", "/public/peaa/sync");
  const mine = (r.body.results ?? []).find((x) => x.account?.toLowerCase() === state.safe.toLowerCase());
  proof.declare = { at: utc(), operation_id: operation.operationId, decision: operation.decision, tx: ex.transactionHash ? txUrl(ex.transactionHash) : null, status: ex.status, published: mine?.sent?.map((x) => ({ kind: x.kind, tx: txUrl(x.tx) })) ?? [] };
  save();
  console.log(`${utc()}  declare: decision ${operation.operationId} ${operation.decision} → ${ex.status} ${proof.declare.tx ?? ""} · published ${JSON.stringify(proof.declare.published)}${mine?.skipped ? ` (${mine.skipped})` : ""}`);
} else {
  console.log("stages: keys | safe | policy | before | bad | timelock | swap | after | registry | declare");
}
