/**
 * Token safety (schema 1.8), the parts with no I/O: which tokens an operation needs a QProof report for, and how a
 * QHooks answer becomes the engines' input. Anything missing, odd or unknown is read the strict way (no report,
 * stale, a required check missing), so a parsing gap can only deny or hold, never allow.
 */
import type { AssetSimulation, Intent, TokenSafety, TokenSafetyReport } from "@palisec/policy-schema";

export const QPROOF_HOST = "https://qhooks.com";
const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const APPROVALS = new Set(["0x095ea7b3", "0x39509351", "0xd505accf"]);
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const LEVELS = new Set(["clear", "watch", "danger", "incomplete", "info"]);
const ADDRESS = /^0x[0-9a-f]{40}$/;

/** The tokens the engines will look up, in their order; `approveOnly` ones need the account's holding read. */
export function tokensToRead(rules: TokenSafety, intent: Pick<Intent, "to" | "data" | "asset_intent">, sim: AssetSimulation | null | undefined) {
  const exempt = new Set(rules.exempt_tokens.map((a) => a.toLowerCase()));
  const out = new Map<string, boolean>();
  const add = (t: string, approveOnly: boolean) => {
    const k = t.toLowerCase();
    if (!ADDRESS.test(k) || k === NATIVE || exempt.has(k)) return;
    out.set(k, (out.get(k) ?? true) && approveOnly);
  };
  const data = intent.data.toLowerCase();
  const sel = data.length >= 10 ? data.slice(0, 10) : null;
  const to = intent.to.toLowerCase();
  if (sel && APPROVALS.has(sel)) add(to, true);
  if (sel === "0x87517c45" && to === PERMIT2) {
    const w = data.slice(10, 74);
    if (/^0{24}[0-9a-f]{40}$/.test(w)) add("0x" + w.slice(24), true);
  }
  for (const a of sim?.approvals ?? []) add(a.token, true);
  for (const f of sim?.inflows ?? []) add(f.token, false);
  for (const f of intent.asset_intent?.receive ?? []) add(f.token, false);
  return [...out].map(([token, approveOnly]) => ({ token: token as `0x${string}`, approveOnly }));
}

/** No report: what the engines get when QHooks is down, slow, refreshing, malformed or has not checked the token. */
export function noReport(token: string, held: boolean): TokenSafetyReport {
  return { token: token.toLowerCase() as `0x${string}`, held, level: null, sellable: null, required_missing: 0, stale: true, checked_at: null, block: null, report_url: null, flags: [] };
}

const rec = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** One QHooks qproof-check answer (HTTP 200 body) as the engines' input for `token`. */
export function parseQproof(body: unknown, token: string, held: boolean): TokenSafetyReport {
  const b = rec(body);
  const subject = rec(b.subject);
  // The answer must be about this token; anything else is no report.
  if (typeof subject.address === "string" && subject.address.toLowerCase() !== token.toLowerCase()) return noReport(token, held);
  if (b.state === "not_checked" || b.state === undefined) return noReport(token, held);
  const verdict = rec(b.verdict);
  const level = typeof verdict.level === "string" && LEVELS.has(verdict.level) ? (verdict.level as TokenSafetyReport["level"]) : null;
  if (level === null) return noReport(token, held);
  const counts = rec(verdict.counts);
  const missing = counts.requiredMissing;
  const freshness = rec(b.freshness);
  const iso = typeof freshness.checkedAt === "string" ? freshness.checkedAt : typeof b.checkedAt === "string" ? b.checkedAt : null;
  const ms = iso ? Date.parse(iso) : NaN;
  const staleFlags = [b.stale, freshness.stale];
  // The exact report version the verdict comes from when QHooks gives one, else the token's report page.
  const links = rec(b.links);
  const onQhooks = (v: unknown): v is string => typeof v === "string" && v.startsWith(`${QPROOF_HOST}/`);
  const link = onQhooks(links.reportVersion) ? links.reportVersion : links.report;
  const sellable = rec(b.keyNumbers).sellable;
  const flags = Array.isArray(verdict.flags)
    ? verdict.flags
        .map((f) => (typeof f === "string" ? f : typeof rec(f).id === "string" ? (rec(f).id as string) : typeof rec(f).label === "string" ? (rec(f).label as string) : null))
        .filter((f): f is string => f !== null)
        .slice(0, 10)
    : [];
  return {
    token: token.toLowerCase() as `0x${string}`,
    held,
    level,
    sellable: typeof sellable === "boolean" ? sellable : null,
    required_missing: Number.isInteger(missing) && (missing as number) >= 0 ? (missing as number) : level === "incomplete" ? 1 : 0,
    // Unknown freshness counts as stale.
    stale: staleFlags.some((s) => s === true) || staleFlags.every((s) => typeof s !== "boolean"),
    checked_at: Number.isFinite(ms) ? Math.floor(ms / 1000) : null,
    block: Number.isInteger(freshness.block) ? (freshness.block as number) : null,
    report_url: onQhooks(link) ? link : null,
    flags,
  };
}

/** The free saved-report endpoint for one token. Without `request=false`, evidence older than 15 minutes queues a refresh. */
export function qproofUrl(chainId: number, token: string): string {
  return `${QPROOF_HOST}/api/v1/agent/qproof-check?chain=${chainId}&token=${token.toLowerCase()}`;
}

/** QHooks' paid fresh scan, which the agent can buy itself (x402) when a report is missing or old. */
export function qproofScanUrl(chainId: number, token: string): string {
  return `${QPROOF_HOST}/api/x402/v1/qproof/scan?chain=${chainId}&address=${token.toLowerCase()}`;
}
