#!/usr/bin/env node
/**
 * Token safety proof run (QHooks QProof, policy schema 1.8). Each case asks QHooks for an unsigned buy of one
 * Robinhood Chain token from the demo account, sends it to Palisec as an operation, and records the decision,
 * the reason code and the QProof report the decision used. Nothing is signed or sent to the chain: a decision is
 * all this asks for.
 *
 *   BASE_URL=... API_KEY=ps_live_... node apps/web/scripts/token-safety-run.mjs run [OUT=path]
 *   BASE_URL=http://localhost:3005 node apps/web/scripts/token-safety-run.mjs setup   (a local test organization only)
 *
 * Cases come from TOKENS (token,label pairs) or the defaults below.
 */
import { writeFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const BASE = (process.env.BASE_URL ?? "https://palisec.tech").replace(/\/+$/, "");
const ORIGIN = new URL(BASE).origin;
const CHAIN = 4663;
/** The public loss-limits demo account. */
const ACCOUNT = "0x667729a0E035332F63e69626CD7A97863C49fD77";
const ROUTER = "0x352a4a1d927ed21bddf5e22b1eed728714438bcd"; // QHooks QFeeRouterV2 on Robinhood Chain
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const AMOUNT_IN = "100000000000000"; // 0.0001 ETH

async function api(method, path, { key, cookie, body } = {}) {
  const h = { origin: ORIGIN };
  if (body !== undefined) h["content-type"] = "application/json";
  if (key) h.authorization = `Bearer ${key}`;
  if (cookie) h.cookie = cookie;
  const res = await fetch(`${BASE}/api/v1${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text.slice(0, 200) };
  }
  return { status: res.status, body: json, headers: res.headers };
}

async function qhooks(name, args) {
  const r = await fetch("https://qhooks.com/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: name, method: "tools/call", params: { name, arguments: args } }) });
  const b = await r.json();
  return b.result?.structuredContent ?? b;
}

/** A local test organization with a token safety policy on the demo account's address (setup stage, local only). */
async function setup() {
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(ORIGIN)) throw new Error("setup runs against a local server only");
  const owner = privateKeyToAccount(generatePrivateKey());
  const c = await api("POST", "/auth/challenges", { body: { address: owner.address, chain_id: CHAIN } });
  const v = await api("POST", "/auth/verify", { body: { nonce: c.body.nonce, signature: await owner.signMessage({ message: c.body.message }) } });
  const cookie = (v.headers.get("set-cookie") ?? "").split(";")[0];
  let r = await api("POST", "/policies", { cookie, body: { name: "Token safety", policy_key: "token_safety_run", chain_id: CHAIN, account: ACCOUNT } });
  const id = r.body.id;
  const d = r.body.draft;
  const doc = {
    ...d,
    schema_version: "1.8",
    asset_safety: { ...d.asset_safety, enabled: false },
    limits: { ...d.limits, max_transaction_value_wei: "1000000000000000", hourly_budget_usd_micros: "100000000", max_pending_operations: 20, max_price_age_seconds: 600 },
    cooldowns: { identical_calldata_seconds: 0, identical_intent_seconds: 0 },
    contracts: { default: "deny", allowlist: [{ address: ROUTER, selectors: ["0xf5ec7c4b"], require_verified_code: false }], denylist: [] },
    human_approval: { usd_threshold_micros: "1000000000", require_for_unknown_methods: false },
    token_safety: { enabled: true, source: "qproof", on_incomplete: "deny", on_watch: "review", watch_review_above_usd_micros: "0", max_report_age_seconds: 21600, fetch: "cached", exempt_tokens: [USDG] },
  };
  r = await api("PUT", `/policies/${id}`, { cookie, body: { document: doc } });
  if (r.body.draft_errors?.length) throw new Error(JSON.stringify(r.body.draft_errors));
  r = await api("POST", `/policies/${id}/activate`, { cookie, body: { confirm: true, draft_hash: r.body.draft_hash } });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  r = await api("POST", "/agents", { cookie, body: { name: "Token safety run", chain_id: CHAIN, account: ACCOUNT, policy_id: id } });
  const agent = r.body.id;
  r = await api("POST", `/agents/${agent}/credentials`, { cookie, body: { label: "token safety run" } });
  return { agent, key: r.body.secret };
}

const DEFAULT_TOKENS = [
  ["0xe7f2fd9c17ec5488358d41b44e5526f748e0063a", "$WATT: rated clear, but the report is older than the policy allows"],
  ["0xbf948bef85717e1d284bf458584afbba0aada5cb", "A token named PALISEC that is not Palisec's: a required check is missing"],
  ["0x6ce0e3dc1ffe90702c915fbf2c9681634745e81d", "A recent launch: a required check is missing"],
];

async function run(key, out) {
  const tokens = process.env.TOKENS ? process.env.TOKENS.split(";").map((p) => p.split(",")) : DEFAULT_TOKENS;
  const results = [];
  const run_at = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  for (const [token, label] of tokens) {
    const plan = await qhooks("prepare_trade", { chain: String(CHAIN), token, side: "buy", amountIn: AMOUNT_IN, trader: ACCOUNT, slippageBps: 500 });
    const tx = plan.transactions?.[0];
    if (!tx) {
      results.push({ token, label, error: `QHooks could not prepare a buy: ${plan.error ?? "no transaction"}` });
      continue;
    }
    const request_id = `qproof_${token.slice(2, 10)}_${Date.now().toString(36)}`;
    const r = await api("POST", "/operations", {
      key,
      body: { request_id, chain_id: CHAIN, to: tx.to, value_wei: BigInt(tx.value ?? 0).toString(), data: tx.data, gas_limit: 600000, deadline: Math.floor(Date.now() / 1000) + 300 },
    });
    const check = (r.body.checks ?? []).find((c) => c.id === "token_safety") ?? null;
    results.push({
      token,
      label,
      at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      operation_id: r.body.operation_id ?? null,
      decision: r.body.decision ?? null,
      reason_code: r.body.reason_code ?? null,
      message: r.body.message ?? r.body.error ?? null,
      check: check ? { status: check.status, detail: check.detail } : null,
      qproof: check?.qproof ?? null,
    });
    console.log(`${label}: ${r.body.decision ?? r.status} ${r.body.reason_code ?? ""}`);
  }
  if (out) writeFileSync(out, JSON.stringify({ network: "Robinhood Chain mainnet", where: BASE, run_at, chain_id: CHAIN, account: ACCOUNT, router: ROUTER, amount_in_wei: AMOUNT_IN, results }, null, 2) + "\n");
  return results;
}

const stage = process.argv[2];
if (stage === "setup") {
  const s = await setup();
  console.log(JSON.stringify(s));
} else if (stage === "run") {
  if (!process.env.API_KEY) throw new Error("API_KEY is required");
  await run(process.env.API_KEY, process.env.OUT ?? null);
} else {
  console.log("usage: token-safety-run.mjs setup | run");
  process.exit(2);
}
