/**
 * Named cases for token safety (schema 1.8, QHooks QProof reports); both engines run them (see the engine
 * parity test).
 */
import { EMPTY_STATE, type Environment, type Intent, type Policy, type TokenSafety, type TokenSafetyReport } from "../src";
import { ACCOUNT, NOW, STOCK, USDG, env, intent, sim, spendPolicy, swapSim } from "./spend-cases";

export const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
const APPROVE = "0x095ea7b3";
const word = (a: string) => a.slice(2).toLowerCase().padStart(64, "0");

export const TS_RULE: TokenSafety = {
  enabled: true,
  source: "qproof",
  on_incomplete: "deny",
  on_watch: "review",
  watch_review_above_usd_micros: "0",
  max_report_age_seconds: 21600,
  fetch: "cached",
  exempt_tokens: [USDG],
};

export function tsPolicy(rule: Partial<TokenSafety> | null = {}): Policy {
  const p = spendPolicy(null);
  const out: Policy = {
    ...p,
    schema_version: "1.8",
    contracts: { ...p.contracts, allowlist: [...p.contracts.allowlist, { address: PERMIT2, selectors: ["0x87517c45"], require_verified_code: false }] },
  };
  if (rule !== null) out.token_safety = { ...TS_RULE, ...rule };
  return out;
}

export function rep(token: string, over: Partial<TokenSafetyReport> = {}): TokenSafetyReport {
  return {
    token: token as TokenSafetyReport["token"],
    held: false,
    level: "clear",
    sellable: true,
    required_missing: 0,
    stale: false,
    checked_at: NOW - 60,
    block: 127_000_000,
    report_url: `https://qhooks.com/proof/robinhood/${token}`,
    flags: [],
    ...over,
  };
}

const withReports = (e: Environment, reports: TokenSafetyReport[] | null): Environment => ({
  ...e,
  token_safety: reports === null ? null : { observed_at: NOW - 2, reports },
});
const buy = (reports: TokenSafetyReport[] | null) => withReports(env(swapSim(5)), reports);
const approveUsdg: Intent = { ...intent(USDG, ""), data: `${APPROVE}${word(STOCK)}${"0".repeat(63)}1` as Intent["data"] };
const approveSim = (reports: TokenSafetyReport[] | null) =>
  withReports(env(sim({ approvals: [{ token: USDG as `0x${string}`, spender: STOCK as `0x${string}`, amount: "1" }] })), reports);
const permit2Approve: Intent = { ...intent(PERMIT2, ""), data: `0x87517c45${word(STOCK)}${word(ACCOUNT)}${"0".repeat(63)}1${"0".repeat(63)}1` as Intent["data"] };

export interface TokenSafetyCase { name: string; policy: Policy; intent: Intent; env: Environment; decision: string; code: string | null }
const SWAP = "0x04e45aaf";
const ROUTER = "0x2222222222222222222222222222222222222222";
export const TOKEN_SAFETY_CASES: TokenSafetyCase[] = [
  { name: "rule off: a swap is not checked", policy: tsPolicy(null), intent: intent(ROUTER, SWAP), env: buy(null), decision: "ALLOW", code: null },
  { name: "the token bought is clear: allowed", policy: tsPolicy(), intent: intent(ROUTER, SWAP), env: buy([rep(STOCK)]), decision: "ALLOW", code: null },
  { name: "the token bought is rated danger: denied", policy: tsPolicy(), intent: intent(ROUTER, SWAP), env: buy([rep(STOCK, { level: "danger", flags: ["honeypot"] })]), decision: "DENY", code: "PS_TOKEN_001" },
  { name: "clear but not sellable in QProof's sell simulation: denied", policy: tsPolicy(), intent: intent(ROUTER, SWAP), env: buy([rep(STOCK, { sellable: false })]), decision: "DENY", code: "PS_TOKEN_001" },
  { name: "danger is denied even when the report is stale", policy: tsPolicy(), intent: intent(ROUTER, SWAP), env: buy([rep(STOCK, { level: "danger", stale: true })]), decision: "DENY", code: "PS_TOKEN_001" },
  { name: "no report for the token bought: fails closed", policy: tsPolicy(), intent: intent(ROUTER, SWAP), env: buy([]), decision: "DENY", code: "PS_TOKEN_002" },
  { name: "QHooks unreachable (no input): fails closed", policy: tsPolicy(), intent: intent(ROUTER, SWAP), env: buy(null), decision: "DENY", code: "PS_TOKEN_002" },
  { name: "token not checked yet (no level): fails closed", policy: tsPolicy(), intent: intent(ROUTER, SWAP), env: buy([rep(STOCK, { level: null, checked_at: null, block: null, report_url: null })]), decision: "DENY", code: "PS_TOKEN_002" },
  { name: "QHooks' stale flag alone does not decide: within the policy's age, clear is allowed", policy: tsPolicy(), intent: intent(ROUTER, SWAP), env: buy([rep(STOCK, { stale: true, checked_at: NOW - 3000 })]), decision: "ALLOW", code: null },
  { name: "report older than the policy's maximum: fails closed", policy: tsPolicy(), intent: intent(ROUTER, SWAP), env: buy([rep(STOCK, { checked_at: NOW - 21601 })]), decision: "DENY", code: "PS_TOKEN_002" },
  { name: "partly checked with a required check missing: fails closed", policy: tsPolicy(), intent: intent(ROUTER, SWAP), env: buy([rep(STOCK, { level: "incomplete", required_missing: 1, sellable: null })]), decision: "DENY", code: "PS_TOKEN_002" },
  { name: "no report with on_incomplete review: held for a person", policy: tsPolicy({ on_incomplete: "review" }), intent: intent(ROUTER, SWAP), env: buy([]), decision: "REQUIRES_HUMAN_SIGNATURE", code: "PS_TOKEN_002" },
  { name: "partly checked, only optional checks missing: treated as watch", policy: tsPolicy(), intent: intent(ROUTER, SWAP), env: buy([rep(STOCK, { level: "incomplete", required_missing: 0 })]), decision: "REQUIRES_HUMAN_SIGNATURE", code: "PS_TOKEN_003" },
  { name: "watch, review above $1, exposure below: allowed", policy: tsPolicy({ watch_review_above_usd_micros: "1000000" }), intent: intent(ROUTER, SWAP), env: buy([rep(STOCK, { level: "watch" })]), decision: "ALLOW", code: null },
  { name: "watch with on_watch allow: allowed", policy: tsPolicy({ on_watch: "allow" }), intent: intent(ROUTER, SWAP), env: buy([rep(STOCK, { level: "watch" })]), decision: "ALLOW", code: null },
  { name: "watch with on_watch deny: denied", policy: tsPolicy({ on_watch: "deny" }), intent: intent(ROUTER, SWAP), env: buy([rep(STOCK, { level: "watch" })]), decision: "DENY", code: "PS_TOKEN_003" },
  { name: "issuer stablecoin (info): normal rules", policy: tsPolicy(), intent: intent(ROUTER, SWAP), env: buy([rep(STOCK, { level: "info" })]), decision: "ALLOW", code: null },
  { name: "the token spent needs no report (selling is never blocked)", policy: tsPolicy({ exempt_tokens: [] }), intent: intent(ROUTER, SWAP), env: buy([rep(STOCK)]), decision: "ALLOW", code: null },
  { name: "approving a token not held, without a report: fails closed", policy: tsPolicy({ exempt_tokens: [] }), intent: approveUsdg, env: approveSim([]), decision: "DENY", code: "PS_TOKEN_002" },
  { name: "approving a held token to sell it: allowed even when rated danger", policy: tsPolicy({ exempt_tokens: [] }), intent: approveUsdg, env: approveSim([rep(USDG, { held: true, level: "danger" })]), decision: "ALLOW", code: null },
  { name: "Permit2 approval of a danger token: denied", policy: tsPolicy(), intent: permit2Approve, env: withReports(env(sim()), [rep(STOCK, { level: "danger" })]), decision: "DENY", code: "PS_TOKEN_001" },
  { name: "a declared receipt is checked too", policy: tsPolicy(), intent: { ...intent(ROUTER, SWAP), asset_intent: { spend: [], receive: [{ token: STOCK as `0x${string}`, amount: "1" }] } }, env: withReports(env(sim()), [rep(STOCK, { level: "danger" })]), decision: "DENY", code: "PS_TOKEN_001" },
  { name: "ETH sent, simulated, nothing received: nothing to check", policy: tsPolicy(), intent: intent("0x9999999999999999999999999999999999999999", "", "req-1", "1000"), env: withReports(env(sim()), null), decision: "ALLOW", code: null },
  { name: "ETH sent to a contract whose receive hands over a danger token: denied", policy: tsPolicy(), intent: intent("0x9999999999999999999999999999999999999999", "", "req-1", "1000"), env: withReports(env(sim({ inflows: [{ token: STOCK as `0x${string}`, amount: "1" }] })), [rep(STOCK, { level: "danger" })]), decision: "DENY", code: "PS_TOKEN_001" },
  { name: "ETH sent without a simulation: fails closed", policy: tsPolicy(), intent: intent("0x9999999999999999999999999999999999999999", "", "req-1", "1000"), env: withReports(env(null), null), decision: "DENY", code: "PS_TOKEN_002" },
  { name: "a contract call without a simulation: fails closed", policy: tsPolicy(), intent: intent(ROUTER, SWAP), env: withReports(env(null), [rep(STOCK)]), decision: "DENY", code: "PS_TOKEN_002" },
  { name: "an exempt token needs no report", policy: tsPolicy({ exempt_tokens: [USDG, STOCK] }), intent: intent(ROUTER, SWAP), env: buy([]), decision: "ALLOW", code: null },
];
export const TOKEN_SAFETY_STATE = EMPTY_STATE;
