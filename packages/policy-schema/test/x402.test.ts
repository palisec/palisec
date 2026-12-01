import { describe, expect, it } from "vitest";
import { classifyPolicyChange, evaluate, REASON_CODES, RETRYABLE, treasuryLockViolation, validatePolicy, type Policy } from "../src";
import { NOW } from "./spend-cases";
import { GUARD } from "./treasury-cases";
import { PAY_RULE, X402_CASES, X402_STATE, payEnv, payIntent, payPolicy } from "./x402-cases";

describe("x402 payments (schema 1.9, Permit2 witness transfers through Tender)", () => {
  for (const c of X402_CASES)
    it(c.name, () => {
      expect(validatePolicy(c.policy)).toEqual([]);
      const r = evaluate(c.policy, c.intent, c.state ?? X402_STATE, c.env);
      expect({ d: r.decision, c: r.reason_code }, r.message).toEqual({ d: c.decision, c: c.code });
    });

  it("an allowed payment reserves its USD amount and says what it pays for", () => {
    const r = evaluate(payPolicy(), payIntent(), X402_STATE, payEnv());
    const pay = r.checks.find((x) => x.id === "payment")!;
    expect(pay.detail).toContain("0xabcdefabcdefabcdefabcdefabcdefabcdefabcd");
    expect(pay.detail).toContain("(12000 USD micros), fee 2000 USDG units");
    expect(r.next_state.reservations.at(-1)!.amount_usd_micros).toBe("12000");
    expect(r.checks.find((x) => x.id === "fee")!.detail).toContain("pays no ETH");
  });

  it("the same Permit2 nonce is refused as a repeat", () => {
    const p = payPolicy({}, (x) => (x.cooldowns.identical_calldata_seconds = 60));
    const first = evaluate(p, payIntent(), X402_STATE, payEnv());
    const again = evaluate(p, payIntent({}, "pay-2"), first.next_state, payEnv());
    expect(again.reason_code).toBe("PS_LOOP_001");
  });

  it("each refusal has a stable code, and none is retryable", () => {
    for (let i = 1; i <= 8; i++) {
      const code = `PS_PAY_00${i}` as keyof typeof REASON_CODES;
      expect(REASON_CODES[code]).toBeTruthy();
      expect(RETRYABLE[code]).toBe(false);
    }
  });

  it("rejects the section on older schema versions and malformed values", () => {
    const old = { ...payPolicy(), schema_version: "1.8" } as Policy;
    expect(validatePolicy(old).map((e) => e.path)).toContain("$.x402_payments");
    const bad = payPolicy({ rail: "other", tokens: [], merchants: ["0x1"], max_payment_usd_micros: "1.5", max_deadline_seconds: 5, extra: true } as never);
    expect(validatePolicy(bad).map((e) => e.path)).toEqual(
      expect.arrayContaining(["$.x402_payments.rail", "$.x402_payments.tokens", "$.x402_payments.merchants", "$.x402_payments.max_payment_usd_micros", "$.x402_payments.max_deadline_seconds", "$.x402_payments.extra"]),
    );
  });

  it("turning payments on, or widening them, is a loosening; narrowing them is not", () => {
    const off = payPolicy(null);
    const on = payPolicy();
    expect(classifyPolicyChange(off, on).loosening).toBe(true);
    expect(classifyPolicyChange(on, off).loosening).toBe(false);
    expect(classifyPolicyChange(on, payPolicy({ max_payment_usd_micros: "9000000" })).loosening).toBe(true);
    expect(classifyPolicyChange(on, payPolicy({ merchants: [] })).loosening).toBe(true);
    expect(classifyPolicyChange(on, payPolicy({ tokens: [...PAY_RULE.tokens, "0x7777777777777777777777777777777777777777"] })).loosening).toBe(true);
    expect(classifyPolicyChange(on, payPolicy({ max_fee_usd_micros: "0", max_deadline_seconds: 60 })).loosening).toBe(false);
    expect(classifyPolicyChange(payPolicy({ merchants: [] }), on).loosening).toBe(false);
  });

  it("a locked treasury guard holds payments to its lock too", () => {
    const guard = (p: Policy) => (p.treasury_guard = JSON.parse(JSON.stringify(GUARD)));
    const v = treasuryLockViolation(payPolicy(null, guard), payPolicy({}, guard), NOW);
    expect(v?.map((c) => c.path)).toContain("$.x402_payments");
    expect(treasuryLockViolation(payPolicy({}, guard), payPolicy({ max_payment_usd_micros: "1" }, guard), NOW)).toBeNull();
  });
});
