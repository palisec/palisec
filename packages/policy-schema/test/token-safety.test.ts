import { describe, expect, it } from "vitest";
import { classifyPolicyChange, evaluate, validatePolicy, type Policy } from "../src";
import { spendPolicy } from "./spend-cases";
import { TOKEN_SAFETY_CASES, TOKEN_SAFETY_STATE, TS_RULE, tsPolicy } from "./token-safety-cases";

describe("token safety (schema 1.8, QProof reports)", () => {
  for (const c of TOKEN_SAFETY_CASES)
    it(c.name, () => {
      expect(validatePolicy(c.policy)).toEqual([]);
      const r = evaluate(c.policy, c.intent, TOKEN_SAFETY_STATE, c.env);
      expect({ d: r.decision, c: r.reason_code }, r.message).toEqual({ d: c.decision, c: c.code });
    });

  it("a denial names the report it was checked against", () => {
    const c = TOKEN_SAFETY_CASES.find((x) => x.name.startsWith("the token bought is rated danger"))!;
    const r = evaluate(c.policy, c.intent, TOKEN_SAFETY_STATE, c.env);
    expect(r.message).toContain("https://qhooks.com/proof/robinhood/");
    expect(r.message).toContain("block 127000000");
    expect(r.retryable).toBe(false);
    const missing = TOKEN_SAFETY_CASES.find((x) => x.name.startsWith("no report for the token bought"))!;
    expect(evaluate(missing.policy, missing.intent, TOKEN_SAFETY_STATE, missing.env).retryable).toBe(true);
  });

  it("rejects schema 1.8 fields on older versions and malformed values", () => {
    const old = { ...spendPolicy(null), schema_version: "1.7", token_safety: TS_RULE } as Policy;
    expect(validatePolicy(old).map((e) => e.path)).toContain("$.token_safety");
    const bad = { ...tsPolicy(), token_safety: { ...TS_RULE, source: "other", on_incomplete: "allow", on_watch: "maybe", watch_review_above_usd_micros: "1.5", max_report_age_seconds: 10, fetch: "free", exempt_tokens: ["0x1"] } } as unknown as Policy;
    expect(validatePolicy(bad).map((e) => e.path)).toEqual(
      expect.arrayContaining([
        "$.token_safety.source", "$.token_safety.on_incomplete", "$.token_safety.on_watch", "$.token_safety.watch_review_above_usd_micros",
        "$.token_safety.max_report_age_seconds", "$.token_safety.fetch", "$.token_safety.exempt_tokens",
      ]),
    );
    const extra = { ...tsPolicy(), token_safety: { ...TS_RULE, extra: 1 } } as unknown as Policy;
    expect(validatePolicy(extra).length).toBeGreaterThan(0);
  });

  it("turning it on tightens at once; loosening or turning it off is delayed", () => {
    const off = tsPolicy(null);
    const on = tsPolicy();
    expect(classifyPolicyChange(off, on).loosening).toBe(false);
    expect(classifyPolicyChange(on, off).loosening).toBe(true);
    expect(classifyPolicyChange(on, tsPolicy({ enabled: false })).loosening).toBe(true);
    expect(classifyPolicyChange(on, tsPolicy({ on_incomplete: "review" })).loosening).toBe(true);
    expect(classifyPolicyChange(tsPolicy({ on_incomplete: "review" }), on).loosening).toBe(false);
    expect(classifyPolicyChange(on, tsPolicy({ on_watch: "allow" })).loosening).toBe(true);
    expect(classifyPolicyChange(on, tsPolicy({ on_watch: "deny" })).loosening).toBe(false);
    expect(classifyPolicyChange(on, tsPolicy({ max_report_age_seconds: 43200 })).loosening).toBe(true);
    expect(classifyPolicyChange(on, tsPolicy({ max_report_age_seconds: 600 })).loosening).toBe(false);
    expect(classifyPolicyChange(on, tsPolicy({ watch_review_above_usd_micros: "5000000" })).loosening).toBe(true);
    expect(classifyPolicyChange(on, tsPolicy({ exempt_tokens: [...TS_RULE.exempt_tokens, "0x7777777777777777777777777777777777777777"] })).loosening).toBe(true);
    expect(classifyPolicyChange(on, tsPolicy({ exempt_tokens: [] })).loosening).toBe(false);
    expect(classifyPolicyChange(on, tsPolicy({ fetch: "paid" })).loosening).toBe(true);
  });
});
