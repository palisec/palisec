import { describe, expect, it } from "vitest";
import { evaluate, REASON_CODES, RETRYABLE, validatePolicy } from "../src";
import { OWNER_SWAP_CASES, OWNER_SWAP_STATE } from "./owner-swap-cases";

describe("making an account fully bound (owner swap to a checked timelock)", () => {
  for (const c of OWNER_SWAP_CASES)
    it(c.name, () => {
      expect(validatePolicy(c.policy)).toEqual([]);
      const r = evaluate(c.policy, c.intent, OWNER_SWAP_STATE, c.env);
      expect({ d: r.decision, c: r.reason_code }, r.message).toEqual({ d: c.decision, c: c.code });
    });

  it("the allowed swap says why it binds the account, and skips no later check", () => {
    const c = OWNER_SWAP_CASES[0]!;
    const r = evaluate(c.policy, c.intent, OWNER_SWAP_STATE, c.env);
    const cfg = r.checks.find((x) => x.id === "account_config")!;
    expect(cfg.detail).toContain("binds the account further");
    expect(r.checks.find((x) => x.id === "target")!.status).toBe("pass");
    expect(r.checks.find((x) => x.id === "treasury")!.status).toBe("pass");
  });

  it("each refusal has its own code, and none is retryable", () => {
    for (const code of ["PS_SAFE_002", "PS_SAFE_003", "PS_SAFE_004", "PS_SAFE_005"] as const) {
      expect(REASON_CODES[code]).toBeTruthy();
      expect(RETRYABLE[code]).toBe(false);
    }
  });
});
