import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { noReport, parseQproof, qproofScanUrl, qproofUrl, tokensToRead } from "../src/lib/token-safety-check.ts";

const T = "0x20429af7ca3b0ce4d99edbaa0693f26c5df05195";
const U = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
const RULES = { enabled: true, source: "qproof", on_incomplete: "deny", on_watch: "review", watch_review_above_usd_micros: "0", max_report_age_seconds: 3600, fetch: "cached", exempt_tokens: [U] } as const;

/** The shape QHooks returns (trimmed to the fields Palisec reads). */
const answer = (over: Record<string, unknown> = {}) => ({
  version: 2,
  state: "ready",
  subject: { chain: "robinhood", address: T },
  verdict: { level: "clear", flags: [], counts: { danger: 0, watch: 0, clear: 30, incomplete: 0, info: 3, requiredMissing: 0, optionalMissing: 0, total: 33 } },
  freshness: { checkedAt: "2026-12-01T05:53:00.869Z", ageSec: 60, block: 127117362, stale: false },
  keyNumbers: { sellable: true, buyTaxPct: 0, sellTaxPct: 0 },
  links: { report: `https://qhooks.com/proof/robinhood/${T}` },
  checkedAt: "2026-12-01T05:53:00.869Z",
  stale: false,
  ...over,
});

describe("QProof answers become engine input; anything unclear is never clear", () => {
  it("reads a clear, current report", () => {
    assert.deepEqual(parseQproof(answer(), T, false), {
      token: T, held: false, level: "clear", sellable: true, required_missing: 0, stale: false,
      checked_at: Math.floor(Date.parse("2026-12-01T05:53:00.869Z") / 1000), block: 127117362,
      report_url: `https://qhooks.com/proof/robinhood/${T}`, flags: [],
    });
  });
  it("keeps danger, flags and a failed sell", () => {
    const r = parseQproof(answer({ verdict: { level: "danger", flags: ["honeypot", { id: "mintable" }], counts: { requiredMissing: 0 } }, keyNumbers: { sellable: false } }), T, false);
    assert.equal(r.level, "danger");
    assert.equal(r.sellable, false);
    assert.deepEqual(r.flags, ["honeypot", "mintable"]);
  });
  it("not checked, an unknown level or another token's answer is no report", () => {
    assert.deepEqual(parseQproof(answer({ state: "not_checked" }), T, true), noReport(T, true));
    assert.deepEqual(parseQproof(answer({ verdict: { level: "safe" } }), T, false), noReport(T, false));
    assert.deepEqual(parseQproof(answer({ subject: { address: U } }), T, false), noReport(T, false));
    assert.deepEqual(parseQproof("<html>", T, false), noReport(T, false));
    assert.equal(noReport(T, false).level, null);
  });
  it("stale when QHooks says so, and when freshness is unknown", () => {
    assert.equal(parseQproof(answer({ stale: true }), T, false).stale, true);
    assert.equal(parseQproof(answer({ stale: undefined, freshness: { checkedAt: "2026-12-01T05:53:00Z" } }), T, false).stale, true);
  });
  it("partly checked without counts is taken as a required check missing", () => {
    const r = parseQproof(answer({ verdict: { level: "incomplete", flags: [] } }), T, false);
    assert.equal(r.required_missing, 1);
    assert.equal(parseQproof(answer({ verdict: { level: "incomplete", counts: { requiredMissing: 1 } } }), T, false).required_missing, 1);
  });
  it("keeps the exact report version when QHooks gives one", () => {
    const v = `https://qhooks.com/proof/robinhood/${T}/b19a84cf-7c43-471f-a482-fdc0ea7e72a9`;
    assert.equal(parseQproof(answer({ links: { report: `https://qhooks.com/proof/robinhood/${T}`, reportVersion: v } }), T, false).report_url, v);
    assert.equal(parseQproof(answer({ links: { report: `https://qhooks.com/proof/robinhood/${T}`, reportVersion: "https://evil.example/x" } }), T, false).report_url, `https://qhooks.com/proof/robinhood/${T}`);
  });
  it("optional checks not read do not make a clear report incomplete", () => {
    const r = parseQproof(answer({ verdict: { level: "clear", flags: [], counts: { clear: 23, incomplete: 5, requiredMissing: 0, optionalMissing: 5, total: 36 } } }), T, false);
    assert.equal(r.level, "clear");
    assert.equal(r.required_missing, 0);
  });
  it("a report link off QHooks is dropped, a bad time is null", () => {
    const r = parseQproof(answer({ links: { report: "https://evil.example/x" }, freshness: { checkedAt: "soon", block: "1" }, checkedAt: "soon" }), T, false);
    assert.equal(r.report_url, null);
    assert.equal(r.checked_at, null);
    assert.equal(r.block, null);
  });
});

describe("which tokens need a report", () => {
  const word = (a: string) => a.slice(2).toLowerCase().padStart(64, "0");
  it("tokens received and approved, not the ones spent; exempt and ETH skipped", () => {
    const sim = { block_number: 1, observed_at: 1, reverted: false, outflows: [{ token: T, amount: "5" }], inflows: [{ token: "0xEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE", amount: "1" }, { token: U, amount: "1" }, { token: "0x7777777777777777777777777777777777777777", amount: "1" }], approvals: [{ token: T, spender: U, amount: "5" }], sell: null, tax_bps: null, round_trip_loss_bps: null } as never;
    assert.deepEqual(tokensToRead(RULES as never, { to: "0x2222222222222222222222222222222222222222", data: "0x04e45aaf" }, sim), [
      { token: T, approveOnly: true },
      { token: "0x7777777777777777777777777777777777777777", approveOnly: false },
    ]);
  });
  it("approve, permit and Permit2 approvals name their token", () => {
    assert.deepEqual(tokensToRead(RULES as never, { to: T, data: `0x095ea7b3${word(U)}${"0".repeat(64)}` }, null), [{ token: T, approveOnly: true }]);
    assert.deepEqual(tokensToRead(RULES as never, { to: PERMIT2 as `0x${string}`, data: `0x87517c45${word(T)}${word(U)}` }, null), [{ token: T, approveOnly: true }]);
    assert.deepEqual(tokensToRead(RULES as never, { to: T, data: "0x" }, null), []);
  });
  it("a token both received and approved is read as received", () => {
    const sim = { inflows: [{ token: T, amount: "1" }], approvals: [{ token: T, spender: U, amount: "1" }] } as never;
    assert.deepEqual(tokensToRead(RULES as never, { to: U, data: "0x04e45aaf" }, sim), [{ token: T, approveOnly: false }]);
  });
  it("uses QHooks' own endpoints", () => {
    assert.equal(qproofUrl(4663, T.toUpperCase().replace("0X", "0x")), `https://qhooks.com/api/v1/agent/qproof-check?chain=4663&token=${T}`);
    assert.equal(qproofScanUrl(4663, T), `https://qhooks.com/api/x402/v1/qproof/scan?chain=4663&address=${T}`);
  });
});
