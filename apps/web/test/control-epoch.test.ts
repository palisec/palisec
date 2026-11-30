import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseTag, publishChecks, staleOf, tagFor, targetKey, type Checked, type Live } from "../src/lib/control-epoch-check.ts";

const RES = "0x7b9F2Ef16eAEa276eE9f2884A22A1b33A470c959";
const NFT = "0xB3D33Af2cE8cE0792942B487E2213ac665DD83E2";
const F0 = "0x" + "a0".repeat(32);
const F1 = "0x" + "b1".repeat(32);
const bind = (fp: string, id = "1") => ({ resolver: RES, token: NFT, token_id: id, fingerprint: fp }) as Checked["binding"];
const ck = (fp: string, id = "1"): Checked => ({ chain: 4663, binding: bind(fp, id) });
const policy = (fp: string | null, id = "1") =>
  ({ account: { chain_id: 4663, address: "0x1111111111111111111111111111111111111111" }, ...(fp ? { control_binding: bind(fp, id) } : {}) }) as never;
const live = (fp: string, guarded = true, id = "1") => new Map<string, Live>([[targetKey(ck(fp, id)), { guarded, fingerprint: fp }]]);
const BOUND_F0 = [{ id: "p1", checked: ck(F0) }];

describe("control epochs: a pending change applies only in the epoch it was checked in", () => {
  it("a change queued and due under the same control applies", () => {
    assert.deepEqual(staleOf([{ id: "c1", tag: tagFor(BOUND_F0) }], BOUND_F0, live(F0)), []);
  });
  it("a change queued before a sale is cancelled when it comes due", () => {
    assert.deepEqual(staleOf([{ id: "c1", tag: tagFor(BOUND_F0) }], BOUND_F0, live(F1)), ["c1"]);
  });
  it("the new controller's re-publish applies although the active version still names the old fingerprint", () => {
    const checks = publishChecks(policy(F0), policy(F1));
    assert.deepEqual(checks, [ck(F1)]);
    assert.deepEqual(staleOf([{ id: "c1", tag: tagFor(BOUND_F0, { policyId: "p1", checks }) }], BOUND_F0, live(F1)), []);
  });
  it("removing the binding is checked against the binding it removes: cancelled after a sale", () => {
    const checks = publishChecks(policy(F0), policy(null));
    assert.deepEqual(checks, [ck(F0)]);
    const tag = tagFor(BOUND_F0, { policyId: "p1", checks });
    assert.deepEqual(staleOf([{ id: "c1", tag }], BOUND_F0, live(F0)), []);
    assert.deepEqual(staleOf([{ id: "c1", tag }], BOUND_F0, live(F1)), ["c1"]);
  });
  it("re-targeting needs both the old and the new binding live", () => {
    const checks = publishChecks(policy(F0, "1"), policy(F1, "2"));
    assert.equal(checks.length, 2);
    const both = new Map([...live(F0, true, "1"), ...live(F1, true, "2")]);
    const tag = tagFor(BOUND_F0, { policyId: "p1", checks });
    assert.deepEqual(staleOf([{ id: "c1", tag }], BOUND_F0, both), []);
    const oldSold = new Map([...live(F1, true, "1"), ...live(F1, true, "2")]);
    assert.deepEqual(staleOf([{ id: "c1", tag }], BOUND_F0, oldSold), ["c1"]);
  });
  it("an untagged change in a bound organization, or one not checked against a policy bound since, is cancelled", () => {
    assert.deepEqual(staleOf([{ id: "c1", tag: null }], BOUND_F0, live(F0)), ["c1"]);
    assert.deepEqual(staleOf([{ id: "c1", tag: tagFor([]) }], BOUND_F0, live(F0)), ["c1"]);
    const otherTarget = tagFor([{ id: "p1", checked: ck(F0, "9") }]);
    assert.deepEqual(staleOf([{ id: "c1", tag: otherTarget }], BOUND_F0, new Map([...live(F0), ...live(F0, true, "9")])), ["c1"]);
  });
  it("an unguarded path cancels; an unreadable resolver holds everything", () => {
    assert.deepEqual(staleOf([{ id: "c1", tag: tagFor(BOUND_F0) }], BOUND_F0, live(F0, false)), ["c1"]);
    assert.equal(staleOf([{ id: "c1", tag: tagFor(BOUND_F0) }], BOUND_F0, new Map([[targetKey(ck(F0)), null]])), null);
  });
  it("no bound policy: untagged changes apply; a malformed tag is treated as none", () => {
    assert.deepEqual(staleOf([{ id: "c1", tag: null }], [], new Map()), []);
    assert.equal(parseTag("{bad"), null);
    assert.equal(parseTag(JSON.stringify({ p1: [{ chain: 4663 }] })), null);
    assert.deepEqual(parseTag(JSON.stringify(tagFor(BOUND_F0))), tagFor(BOUND_F0));
  });
});
