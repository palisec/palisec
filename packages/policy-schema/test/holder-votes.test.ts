import { describe, expect, it } from "vitest";
import {
  classifyEnvelopeChange,
  classifyPolicyChange,
  compileProposal,
  outsideEnvelope,
  policyInsideEnvelope,
  proposalLockViolation,
  replayBalances,
  snapshotWeight,
  validateChange,
  validateEnvelope,
  type MandateEnvelope,
  type Policy,
} from "../src";
import { NOW } from "./spend-cases";
import { guardPolicy } from "./treasury-cases";

const T = (n: number) => (BigInt(n) * 10n ** 18n).toString();
const envelopeFor = (p: Policy, over: Partial<MandateEnvelope> = {}): MandateEnvelope => ({
  max_transaction_value_wei: p.limits.max_transaction_value_wei,
  max_hourly_budget_usd_micros: p.limits.hourly_budget_usd_micros,
  min_approval_threshold_usd_micros: "0",
  allowed_contracts: p.contracts.allowlist.map((a) => ({ address: a.address, selectors: a.selectors })),
  max_daily_sell_amount: T(10000),
  ...over,
});
const locked = () => guardPolicy(); // daily sell cap 2,000 tokens, locked for 30 days
const unlocked = () => guardPolicy({ locked_until: NOW - 1 });

describe("holder votes on a treasury guard", () => {
  it("validates the daily sell cap change and the envelope field", () => {
    expect(validateChange({ kind: "set_daily_sell_cap", amount: T(1000) })).toEqual([]);
    expect(validateChange({ kind: "set_daily_sell_cap", amount: "1.5" })).not.toEqual([]);
    expect(validateChange({ kind: "set_daily_sell_cap", amount: T(1), extra: 1 })).not.toEqual([]);
    expect(validateEnvelope(envelopeFor(locked()))).toEqual([]);
    expect(validateEnvelope({ ...envelopeFor(locked()), max_daily_sell_amount: "-1" })).not.toEqual([]);
  });

  it("a proposal that raises the cap of a locked guard is refused when proposed (PS_TREASURY_005)", () => {
    const p = locked();
    const v = proposalLockViolation(p, { kind: "set_daily_sell_cap", amount: T(5000) }, envelopeFor(p), NOW);
    expect(v).not.toBeNull();
    expect(v!.map((c) => c.path)).toContain("$.treasury_guard.daily_sell_cap.amount");
    expect(v!.every((c) => c.kind === "loosening")).toBe(true);
  });

  it("a proposal that lowers the cap of a locked guard may open, and compiles to a tightening", () => {
    const p = locked();
    const env = envelopeFor(p);
    expect(proposalLockViolation(p, { kind: "set_daily_sell_cap", amount: T(500) }, env, NOW)).toBeNull();
    const c = compileProposal(p, { kind: "set_daily_sell_cap", amount: T(500) }, env);
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(c.document.treasury_guard!.daily_sell_cap.amount).toBe(T(500));
    expect(c.document.treasury_guard!.locked_until).toBe(p.treasury_guard!.locked_until);
    expect(classifyPolicyChange(p, c.document).loosening).toBe(false);
  });

  it("the same raise is allowed to open once the lock has ended (it is then an ordinary loosening, delayed)", () => {
    const p = unlocked();
    const change = { kind: "set_daily_sell_cap", amount: T(5000) } as const;
    expect(proposalLockViolation(p, change, envelopeFor(p), NOW)).toBeNull();
    const c = compileProposal(p, change, envelopeFor(p));
    expect(c.ok && classifyPolicyChange(p, c.document).loosening).toBe(true);
  });

  it("the envelope bounds the cap: none set means holders cannot change it", () => {
    const p = locked();
    const { max_daily_sell_amount: _, ...noCap } = envelopeFor(p);
    expect(outsideEnvelope({ kind: "set_daily_sell_cap", amount: T(500) }, noCap)).toMatch(/no daily sell cap/);
    expect(outsideEnvelope({ kind: "set_daily_sell_cap", amount: T(10001) }, envelopeFor(p))).toMatch(/above the envelope/);
    expect(policyInsideEnvelope(p, envelopeFor(p, { max_daily_sell_amount: T(1000) }))).toMatch(/daily sell cap/);
  });

  it("without a treasury guard there is nothing to vote on", () => {
    const p = locked();
    p.treasury_guard!.enabled = false;
    const c = compileProposal(p, { kind: "set_daily_sell_cap", amount: T(500) }, envelopeFor(p));
    expect(c.ok).toBe(false);
  });
});

describe("voting weight is the snapshot when the proposal opens", () => {
  const A = "0x00000000000000000000000000000000000000a1";
  const B = "0x00000000000000000000000000000000000000b2";
  const LATE = "0x00000000000000000000000000000000000000c3";
  const ZERO = "0x0000000000000000000000000000000000000000";
  const before = [
    { from: ZERO, to: A, value: 1000n },
    { from: A, to: B, value: 400n },
  ];
  const after = [
    { from: A, to: LATE, value: 300n },
    { from: B, to: A, value: 400n },
  ];

  it("tokens moved in after the snapshot do not count", () => {
    const snap = Object.fromEntries([...replayBalances(before)].map(([k, v]) => [k, v.toString()]));
    expect(snapshotWeight(snap, A)).toEqual({ weight: 600n, code: null });
    expect(snapshotWeight(snap, B)).toEqual({ weight: 400n, code: null });
    // Live balances after the transfers differ, but the vote uses the snapshot.
    const live = replayBalances([...before, ...after]);
    expect(live.get(A)).toBe(700n);
    expect(live.get(LATE)).toBe(300n);
    expect(snapshotWeight(snap, A).weight).toBe(600n);
  });

  it("an address that bought in after the proposal opened has no voting power (PS_MANDATE_001)", () => {
    const snap = Object.fromEntries([...replayBalances(before)].map(([k, v]) => [k, v.toString()]));
    expect(snapshotWeight(snap, LATE)).toEqual({ weight: 0n, code: "PS_MANDATE_001" });
    expect(snapshotWeight(snap, LATE.toUpperCase().replace("0X", "0x"))).toEqual({ weight: 0n, code: "PS_MANDATE_001" });
  });
});

describe("envelope changes", () => {
  const base = envelopeFor(locked());
  const kinds = (next: MandateEnvelope) => classifyEnvelopeChange(base, next).map((c) => `${c.path}:${c.kind}`);
  it("raising or adding the daily sell cap maximum is a loosening (it waits out the delay)", () => {
    expect(kinds({ ...base, max_daily_sell_amount: T(20000) })).toEqual(["$.envelope.max_daily_sell_amount:loosening"]);
    const { max_daily_sell_amount: _, ...without } = base;
    expect(classifyEnvelopeChange(without, base).map((c) => c.kind)).toEqual(["loosening"]);
  });
  it("lowering or removing it is a tightening", () => {
    expect(kinds({ ...base, max_daily_sell_amount: T(100) })).toEqual(["$.envelope.max_daily_sell_amount:tightening"]);
    const { max_daily_sell_amount: _, ...without } = base;
    expect(kinds(without)).toEqual(["$.envelope.max_daily_sell_amount:tightening"]);
  });
  it("the other fields keep their direction", () => {
    expect(kinds({ ...base, min_approval_threshold_usd_micros: "1" })).toEqual(["$.envelope.min_approval_threshold_usd_micros:tightening"]);
    expect(classifyEnvelopeChange({ ...base, min_approval_threshold_usd_micros: "5" }, { ...base, min_approval_threshold_usd_micros: "1" })[0]!.kind).toBe("loosening");
    expect(kinds({ ...base, max_transaction_usd_micros: "1" })).toEqual(["$.envelope.max_transaction_usd_micros:loosening"]);
    expect(kinds(base)).toEqual([]);
  });
});
