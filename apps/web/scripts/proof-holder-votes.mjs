#!/usr/bin/env node
/**
 * Holder votes cannot loosen a locked treasury guard, end to end on a fresh demo account. A demo token
 * (HolderVoteDemoToken, fixed supply, no owner) is the project token; the demo Safe holds some of it under a
 * treasury guard with a daily sell cap, locked. Its holders vote through a holder mandate on that token:
 *   - a proposal that raises the cap is refused when it is proposed (PS_TREASURY_005), recorded, never opened;
 *   - a proposal that lowers the cap opens with a snapshot; tokens moved in after it opens do not count, and a
 *     wallet that bought in after it opened cannot vote (PS_MANDATE_001);
 *   - the lower cap passes and applies at once: a sell the old cap allowed is now denied (PS_TREASURY_002).
 * Keys and state stay outside the repository; keys are never printed. Stages that send a transaction need --send.
 *
 *   keys · token · safe · policy · mandate · loosen · tighten · buyin · vote · close · recount · status
 *   (STATE=<path> BASE_URL=… RPC_URL=… [FORK=1] [--send])
 *
 * With FORK=1 the RPC is a local fork of Robinhood Chain mainnet: keys are funded there for free. The policy
 * requires the token's source to be verified on Blockscout only with TOKEN_VERIFIED=1 (its source is in
 * demo-token/).
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, encodeAbiParameters, encodeFunctionData, erc20Abi, formatEther, formatUnits, getAddress, http, parseAbi, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createPalisec } from "../../../packages/sdk/dist/index.js";

const BASE = (process.env.BASE_URL ?? "https://palisec.tech").replace(/\/+$/, "");
const RPC = process.env.RPC_URL ?? "https://rpc.mainnet.chain.robinhood.com";
const FORK = process.env.FORK === "1";
const EXPLORER = "https://robinhoodchain.blockscout.com";
const STATE = process.env.STATE;
if (!STATE) throw new Error("STATE=<path to a state file outside the repository> is required");
const SLUG = process.env.MANDATE_SLUG ?? "holder-votes-demo";
const FACTORY = "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67";
const SINGLETON = "0x41675C099F32341bf84BFc5382aF534df5C7461a";
const MODULE = "0x75cf11467937ce3F2f357CE24ffc3DBF8fD5c226";
const MODULE_SETUP = "0x2dd68b007B46fBe91B9A7c3EDa5A7a1063cB5b47";
const ENTRY_POINT = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";
const ZERO = "0x0000000000000000000000000000000000000000";
const T = (n) => BigInt(n) * 10n ** 18n;
const SUPPLY = T(1_000_000);
// Who holds what before the vote opens, and what moves in after it opens.
const HOLD = { voterA: T(6000), voterB: T(4000), safe: T(10000) };
const AFTER = { late: T(3000), voterB: T(2000) };
const CAP = T(1000); // the guard's daily sell cap, locked
const RAISE = T(5000); // refused: would loosen the locked guard
const LOWER = T(500); // passes and applies at once
const SELL = T(800); // allowed under 1,000, denied under 500
const LOCK_DAYS = 30;
const VOTING_SECONDS = 300;

const artifact = JSON.parse(readFileSync(fileURLToPath(new URL("./demo-token/HolderVoteDemoToken.json", import.meta.url)), "utf8"));
const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
const save = () => writeFileSync(STATE, JSON.stringify(state, null, 2));
if (!state.keys) {
  state.keys = { owner: generatePrivateKey(), agent: generatePrivateKey(), voterA: generatePrivateKey(), voterB: generatePrivateKey(), late: generatePrivateKey(), venue: generatePrivateKey() };
  save();
}
const K = Object.fromEntries(Object.entries(state.keys).map(([k, v]) => [k, privateKeyToAccount(v)]));
const [stage] = process.argv.slice(2).filter((a) => a !== "--send");
const SEND = process.argv.includes("--send");
const chain = { id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC) });
const wallet = createWalletClient({ account: K.owner, chain, transport: http(RPC) });
const utc = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");
const txUrl = (h) => (FORK ? `fork:${h}` : `${EXPLORER}/tx/${h}`);
const proof = (state.proof ??= {});
const needSend = (what) => {
  if (SEND) return true;
  console.log(`${utc()}  preview: ${what}. Nothing sent; add --send to send it.`);
  return false;
};

async function call(method, path, { cookie, key, body } = {}) {
  const h = { origin: new URL(BASE).origin };
  if (body !== undefined) h["content-type"] = "application/json";
  if (cookie) h.cookie = cookie;
  if (key) h.authorization = `Bearer ${key}`;
  const res = await fetch(`${BASE}/api/v1${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
async function signIn() {
  const c = await call("POST", "/auth/challenges", { body: { address: K.owner.address, chain_id: 4663 } });
  const res = await fetch(`${BASE}/api/v1/auth/verify`, {
    method: "POST",
    headers: { origin: new URL(BASE).origin, "content-type": "application/json" },
    body: JSON.stringify({ nonce: c.body.nonce, signature: await K.owner.signMessage({ message: c.body.message }) }),
  });
  if (res.status !== 200) throw new Error(`sign-in ${res.status}`);
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
}
const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}` : JSON.stringify(v));
const DOMAIN = { name: "Palisec Mandates", version: "1", chainId: 4663 };
const bal = (a) => pub.readContract({ address: state.token, abi: erc20Abi, functionName: "balanceOf", args: [a] });
const send = async (tx) => {
  const hash = await wallet.sendTransaction(tx);
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`transaction failed ${hash}`);
  return { hash, receipt: r };
};
const moveTokens = async (to, amount) => (await send({ to: state.token, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] }) })).hash;
const safeNonce = () => pub.readContract({ address: ENTRY_POINT, abi: parseAbi(["function getNonce(address,uint192) view returns (uint256)"]), functionName: "getNonce", args: [state.safe, 0n] });
const sellIntent = () => ({ to: state.token, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [K.venue.address, SELL] }), gasLimit: 120_000 });
const palisec = () => createPalisec({ apiKey: state.api_key, baseUrl: `${BASE}/api/v1`, maxRetries: 0 });

async function propose(voter, title, change) {
  const nonce = `p${Date.now()}`;
  const signature = await voter.signTypedData({
    domain: DOMAIN,
    types: { Proposal: [{ name: "mandate", type: "string" }, { name: "title", type: "string" }, { name: "change", type: "string" }, { name: "nonce", type: "string" }] },
    primaryType: "Proposal",
    message: { mandate: SLUG, title, change: canonical(change), nonce },
  });
  return call("POST", `/public/mandates/${SLUG}/proposals`, { body: { title, change, nonce, proposer: voter.address, signature } });
}
async function vote(voter, p) {
  const signature = await voter.signTypedData({
    domain: DOMAIN,
    types: { Vote: [{ name: "mandate", type: "string" }, { name: "proposalId", type: "string" }, { name: "choice", type: "uint8" }, { name: "snapshotBlock", type: "uint256" }] },
    primaryType: "Vote",
    message: { mandate: SLUG, proposalId: p.proposal_id, choice: 0, snapshotBlock: BigInt(p.snapshot_block) },
  });
  return call("POST", `/public/mandates/${SLUG}/proposals/${p.proposal_id}/votes`, { body: { voter: voter.address, choice: "for", signature } });
}

if (stage === "keys") {
  if (FORK) await pub.request({ method: "anvil_setBalance", params: [K.owner.address, `0x${parseEther("1").toString(16)}`] });
  for (const [k, a] of Object.entries(K)) console.log(`${k.padEnd(7)} ${a.address}`);
  console.log(`owner ETH ${formatEther(await pub.getBalance({ address: K.owner.address }))}`);
} else if (stage === "token") {
  if (state.token) {
    console.log(`token ${state.token}`);
    process.exit(0);
  }
  if (!needSend("deploy the demo token (1,000,000 HVDEMO to the demo owner)")) process.exit(0);
  const args = encodeAbiParameters([{ type: "uint256" }], [SUPPLY]);
  const { hash, receipt } = await send({ data: `${artifact.bytecode}${args.slice(2)}` });
  state.token = getAddress(receipt.contractAddress);
  state.token_block = receipt.blockNumber.toString();
  proof.token = { at: utc(), address: state.token, tx: txUrl(hash), block: state.token_block };
  save();
  console.log(`${utc()}  HVDEMO ${state.token} at block ${state.token_block}: ${txUrl(hash)}`);
} else if (stage === "safe") {
  const cookie = await signIn();
  const cfg = await call("GET", "/smart-accounts?chain_id=4663", { cookie });
  state.cosigner = cfg.body.palisec_signer;
  const initializer = encodeFunctionData({
    abi: parseAbi(["function setup(address[] _owners, uint256 _threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)"]),
    functionName: "setup",
    args: [[K.agent.address, state.cosigner, K.owner.address], 2n, MODULE_SETUP, encodeFunctionData({ abi: parseAbi(["function enableModules(address[] modules)"]), functionName: "enableModules", args: [[MODULE]] }), MODULE, ZERO, 0n, ZERO],
  });
  const abi = parseAbi(["function createProxyWithNonce(address _singleton, bytes initializer, uint256 saltNonce) returns (address proxy)"]);
  state.salt ??= String(Date.now());
  const { result } = await pub.simulateContract({ account: K.owner, address: FACTORY, abi, functionName: "createProxyWithNonce", args: [SINGLETON, initializer, BigInt(state.salt)] });
  state.safe = result;
  save();
  if (!needSend(`create the Safe ${state.safe} (agent key, Palisec co-signer, the demo owner; 2 of 3) and send it 10,000 HVDEMO`)) process.exit(0);
  const created = await send({ to: FACTORY, data: encodeFunctionData({ abi, functionName: "createProxyWithNonce", args: [SINGLETON, initializer, BigInt(state.salt)] }) });
  const funded = await moveTokens(state.safe, HOLD.safe);
  proof.safe = { at: utc(), address: state.safe, tx: txUrl(created.hash), tokens_tx: txUrl(funded) };
  save();
  console.log(`${utc()}  Safe ${state.safe}: ${txUrl(created.hash)} · 10,000 HVDEMO in ${txUrl(funded)}`);
} else if (stage === "policy") {
  const cookie = await signIn();
  const p = await call("POST", "/policies", { cookie, body: { name: "Holder votes demo treasury", policy_key: "holder_votes_demo", chain_id: 4663, account: state.safe } });
  if (!p.body.id) throw new Error(JSON.stringify(p.body));
  const lockedUntil = Math.floor(Date.now() / 1000) + LOCK_DAYS * 86400;
  const doc = {
    ...p.body.draft,
    schema_version: "1.9",
    limits: { ...p.body.draft.limits, max_transaction_value_wei: "0", hourly_budget_usd_micros: "1000000", max_price_age_seconds: 120 },
    cooldowns: { identical_calldata_seconds: 0, identical_intent_seconds: 0 },
    contracts: { default: "deny", allowlist: [{ address: state.token, selectors: ["0xa9059cbb"], require_verified_code: !FORK && process.env.TOKEN_VERIFIED === "1" }], denylist: [] },
    human_approval: { usd_threshold_micros: "1000000", require_for_unknown_methods: false },
    treasury_guard: {
      enabled: true, project_token: state.token, allowed_destinations: [], allowed_sell_venues: [K.venue.address],
      daily_sell_cap: { amount: CAP.toString(), pct_of_holdings_bps: null }, approvals: "exact_to_venues", protect_liquidity: false, lp_tokens: [], locked_until: lockedUntil,
    },
  };
  const s = await call("PUT", `/policies/${p.body.id}`, { cookie, body: { document: doc } });
  if (s.body.draft_errors?.length || !s.body.draft_hash) throw new Error(JSON.stringify(s.body).slice(0, 400));
  const a = await call("POST", `/policies/${p.body.id}/activate`, { cookie, body: { confirm: true, draft_hash: s.body.draft_hash } });
  if (a.status !== 200) throw new Error(`activate ${a.status} ${JSON.stringify(a.body).slice(0, 300)}`);
  const ag = await call("POST", "/agents", { cookie, body: { name: "Holder votes demo agent", chain_id: 4663, account: state.safe, policy_id: p.body.id } });
  const k = await call("POST", `/agents/${ag.body.id}/credentials`, { cookie, body: { label: "holder votes demo" } });
  if (!k.body.secret) throw new Error(`credential ${k.status}`);
  Object.assign(state, { policy_id: p.body.id, agent_id: ag.body.id, api_key: k.body.secret, locked_until: lockedUntil, venue: K.venue.address });
  proof.policy = { at: utc(), version: a.body.active_version ?? a.body.activated_version ?? 1, daily_sell_cap: CAP.toString(), locked_until: new Date(lockedUntil * 1000).toISOString().replace(".000Z", "Z"), venue: K.venue.address };
  save();
  console.log(`${utc()}  treasury guard on: daily sell cap 1,000 HVDEMO, locked until ${proof.policy.locked_until}; agent ${ag.body.id}`);
} else if (stage === "mandate") {
  const cookie = await signIn();
  const envelope = {
    max_transaction_value_wei: "0",
    max_hourly_budget_usd_micros: "1000000",
    min_approval_threshold_usd_micros: "1000000",
    allowed_contracts: [{ address: state.token, selectors: ["0xa9059cbb"] }],
    max_daily_sell_amount: RAISE.toString(),
  };
  const m = await call("POST", "/mandates", {
    cookie,
    body: { slug: SLUG, name: "Holder votes demo: HVDEMO treasury", agent_id: state.agent_id, voting_period_seconds: VOTING_SECONDS, quorum: "1000", pass_bps: 5000, proposer_min: "1", envelope, demo: true, token: "project", token_start_block: state.token_block },
  });
  if (m.status !== 201) throw new Error(`mandate ${m.status} ${JSON.stringify(m.body).slice(0, 300)}`);
  if (!needSend("send 6,000 HVDEMO to voter A and 4,000 to voter B (their holdings before any proposal)")) process.exit(0);
  const a = await moveTokens(K.voterA.address, HOLD.voterA);
  const b = await moveTokens(K.voterB.address, HOLD.voterB);
  state.mandate_id = m.body.id;
  proof.mandate = { at: utc(), slug: SLUG, envelope_max_daily_sell: RAISE.toString(), voting_seconds: VOTING_SECONDS, voterA: K.voterA.address, voterB: K.voterB.address, voterA_tx: txUrl(a), voterB_tx: txUrl(b) };
  save();
  console.log(`${utc()}  mandate ${BASE}/m/${SLUG}: HVDEMO holders vote, 5-minute votes, quorum 1,000; voter A 6,000 (${txUrl(a)}), voter B 4,000 (${txUrl(b)})`);
} else if (stage === "loosen") {
  const before = await safeNonce();
  const r = await propose(K.voterA, "Raise the treasury daily sell cap to 5,000 HVDEMO", { kind: "set_daily_sell_cap", amount: RAISE.toString() });
  const after = await safeNonce();
  const s = await call("GET", `/public/mandates/${SLUG}`);
  proof.loosen = {
    at: utc(), http: r.status, reason_code: r.body.error?.code ?? null, message: r.body.error?.message ?? null, refusal_id: r.body.error?.refusal_id ?? null, opened: r.status === 201,
    policy_version: s.body.active?.version, daily_sell_cap_after: s.body.active?.treasury_guard?.daily_sell_cap?.amount, safe_nonce_before: before.toString(), safe_nonce_after: after.toString(),
  };
  save();
  console.log(`${utc()}  raise to 5,000: HTTP ${r.status} ${proof.loosen.reason_code} refusal ${proof.loosen.refusal_id} · policy v${proof.loosen.policy_version}, cap ${formatUnits(BigInt(proof.loosen.daily_sell_cap_after), 18)} · Safe nonce ${before} -> ${after}`);
} else if (stage === "tighten") {
  // The sell the lower cap will stop: allowed now (a dry run, nothing reserved or signed).
  const ev = await palisec().evaluate(sellIntent());
  proof.sell_before = { at: utc(), decision: ev.decision, reason_code: ev.reasonCode ?? null, message: ev.message };
  const r = await propose(K.voterA, "Lower the treasury daily sell cap to 500 HVDEMO", { kind: "set_daily_sell_cap", amount: LOWER.toString() });
  if (r.status !== 201) throw new Error(`proposal ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  state.proposal = r.body;
  proof.tighten = { at: utc(), proposal_id: r.body.proposal_id, number: r.body.number, snapshot_block: r.body.snapshot_block, closes_at: r.body.closes_at };
  save();
  console.log(`${utc()}  sell of 800 before the vote: ${ev.decision} (dry run) · proposal #${r.body.number} ${r.body.proposal_id} opened at snapshot block ${r.body.snapshot_block}, closes ${r.body.closes_at}`);
} else if (stage === "buyin") {
  if (!needSend("after the proposal opened: send 3,000 HVDEMO to a new wallet and 2,000 more to voter B")) process.exit(0);
  const late = await moveTokens(K.late.address, AFTER.late);
  const more = await moveTokens(K.voterB.address, AFTER.voterB);
  const block = (await pub.getTransactionReceipt({ hash: more })).blockNumber;
  proof.buyin = { at: utc(), late: K.late.address, late_tx: txUrl(late), voterB_more_tx: txUrl(more), block: block.toString(), voterB_balance_now: (await bal(K.voterB.address)).toString(), late_balance_now: (await bal(K.late.address)).toString() };
  save();
  console.log(`${utc()}  after the snapshot (block ${block}): new wallet 3,000 HVDEMO (${txUrl(late)}), voter B now ${formatUnits(BigInt(proof.buyin.voterB_balance_now), 18)} (${txUrl(more)})`);
} else if (stage === "vote") {
  const p = state.proposal;
  const out = {};
  for (const [name, v] of [["voterA", K.voterA], ["voterB", K.voterB], ["late", K.late]]) {
    const r = await vote(v, p);
    out[name] = { address: v.address, http: r.status, weight: r.body.weight ?? null, reason_code: r.body.error?.code ?? null, message: r.body.error?.message ?? null };
    console.log(`${utc()}  ${name} for: HTTP ${r.status} ${r.body.weight ? `weight ${formatUnits(BigInt(r.body.weight), 18)}` : `${r.body.error?.code}: ${r.body.error?.message}`}`);
  }
  proof.votes = { at: utc(), ...out };
  save();
} else if (stage === "close") {
  const s = await call("GET", `/public/mandates/${SLUG}`);
  const p = s.body.proposals.find((x) => x.id === state.proposal.proposal_id);
  console.log(`${utc()}  #${p.number} ${p.state} applied=${p.applied} v${p.policy_version} · active v${s.body.active.version} cap ${formatUnits(BigInt(s.body.active.treasury_guard.daily_sell_cap.amount), 18)}`);
  if (p.state === "open") process.exit(0);
  const before = await safeNonce();
  const op = await palisec().authorize(sellIntent());
  const after = await safeNonce();
  proof.close = { at: utc(), state: p.state, applied: p.applied, policy_version: p.policy_version, tally: p.tally, active_version: s.body.active.version, daily_sell_cap_after: s.body.active.treasury_guard.daily_sell_cap.amount };
  proof.sell_after = { at: utc(), operation_id: op.operationId, decision: op.decision, reason_code: op.reasonCode ?? null, message: op.message, safe_nonce_before: before.toString(), safe_nonce_after: after.toString() };
  save();
  console.log(`${utc()}  sell of 800 after the vote: ${op.decision} ${op.reasonCode ?? ""} decision ${op.operationId} · Safe nonce ${before} -> ${after}`);
} else if (stage === "recount") {
  const file = await call("GET", `/public/mandates/${SLUG}/proposals/${state.proposal.proposal_id}/vote-file`);
  const path = join(tmpdir(), `vote-file-${state.proposal.proposal_id}.json`);
  writeFileSync(path, JSON.stringify(file.body, null, 2));
  const rc = spawnSync(process.execPath, [fileURLToPath(new URL("./recount-mandate.mjs", import.meta.url)), path, RPC], { encoding: "utf8" });
  proof.recount = { at: utc(), output: rc.stdout.trim().split("\n").slice(-6) };
  save();
  console.log(rc.stdout, rc.stderr);
} else if (stage === "status") {
  console.log(JSON.stringify(proof, null, 2));
} else {
  console.log("stages: keys | token | safe | policy | mandate | loosen | tighten | buyin | vote | close | recount | status");
}
