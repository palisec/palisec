import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergeFeed, parseFeed } from "../src/lib/deny-feed-check.ts";

const A = "0x48309609749d73113a37fbd1da74805b84fe4e26";
const B = "0xfbb464318e8c283a2bf186b6bd6420143338e1c8";
const feed = (entries: unknown[], chainId = 4663) => ({ chainId, updated: "2026-11-27", entries });

describe("imported deny lists: a wrong or poisoned feed is refused, never loosens", () => {
  it("keeps well-formed entries, lowercase and distinct", () => {
    const r = parseFeed(feed([{ address: A.toUpperCase().replace("0X", "0x"), kind: "look-alike" }, { address: A, kind: "look-alike" }, { address: B, kind: "poisoner" }]), 4663);
    assert.deepEqual(r, { ok: true, addresses: [A, B], updated: "2026-11-27" });
  });
  it("refuses the wrong chain, an empty list, a malformed entry, a missing kind", () => {
    assert.equal(parseFeed(feed([{ address: A, kind: "x" }], 1), 4663).ok, false);
    assert.equal(parseFeed(feed([]), 4663).ok, false);
    assert.equal(parseFeed(feed([{ address: "0x123", kind: "x" }]), 4663).ok, false);
    assert.equal(parseFeed(feed([{ address: A }]), 4663).ok, false);
    assert.equal(parseFeed("not json", 4663).ok, false);
  });
  it("refuses a feed that lists a protected address (USDG)", () => {
    const r = parseFeed(feed([{ address: A, kind: "x" }, { address: "0x5fc5360d0400a0fd4f2af552add042d716f1d168", kind: "fake-token" }]), 4663);
    assert.deepEqual(r, { ok: false, reason: "lists a protected address" });
  });
  it("only adds: an entry missing from a later fetch stays listed", () => {
    assert.deepEqual(mergeFeed([A, B], [B]), { list: [A, B], added: 0 });
    assert.deepEqual(mergeFeed([A], [A, B]), { list: [A, B], added: 1 });
  });
  it("refuses a flood of new entries at once", () => {
    const many = Array.from({ length: 201 }, (_, i) => "0x" + i.toString(16).padStart(40, "0"));
    assert.ok("refused" in mergeFeed([A], many));
    assert.ok("list" in mergeFeed([], many));
  });
});
