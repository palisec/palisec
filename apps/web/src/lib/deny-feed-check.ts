/** Checks for imported deny lists (pure, unit-tested). An update that fails any check is refused. */

const ADDRESS = /^0x[0-9a-f]{40}$/;
const MAX_ENTRIES = 5000;
const MAX_NEW_PER_IMPORT = 200;

/**
 * Addresses a feed may never list (official contracts and demo accounts). A feed naming one is treated as
 * poisoned and the whole update is refused.
 */
const PROTECTED = new Set(
  [
    "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", // USDG
    "0x1B4d04c8A67bf98BdF791EF928482bcB225d71AB", // $PALISEC
    "0x9f7383a2fcb30124A203D359e7a403F750a56501", // Pons curve
    "0x4d37D0aD95593b2C65A0c2A98D5676D51DF3FDAB", // policy registry v3
    "0xD5F516d43450293ac9A77BB53e40E2D8bE2F5c3a", // credits
    "0x628FdA166280b9E2C5E5FBD89fDDDaCe626d8ec7", // Palisec co-signer
    "0x667729a0E035332F63e69626CD7A97863C49fD77", // demo account
    "0x42ed29379374567c3b540cC8f1C01E4FaE422522", // demo account
    "0x9aEC761B2F0FdA08C683e8388478C9A2F7C9170c", // demo account
    "0x0000000000000000000000000000000000000000",
  ].map((a) => a.toLowerCase()),
);

export type FeedCheck = { ok: true; addresses: string[]; updated: string | null } | { ok: false; reason: string };

/** Validates a fetched feed body. Pure, so it is unit-tested without the network. */
export function parseFeed(body: unknown, chainId: number): FeedCheck {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, reason: "not an object" };
  const b = body as Record<string, unknown>;
  if (b.chainId !== chainId) return { ok: false, reason: "wrong chain" };
  if (!Array.isArray(b.entries)) return { ok: false, reason: "entries missing" };
  if (b.entries.length === 0) return { ok: false, reason: "empty list" };
  if (b.entries.length > MAX_ENTRIES) return { ok: false, reason: "too many entries" };
  const out: string[] = [];
  for (const e of b.entries) {
    const a = typeof e === "object" && e !== null ? (e as Record<string, unknown>).address : undefined;
    if (typeof a !== "string" || !ADDRESS.test(a.toLowerCase())) return { ok: false, reason: "malformed entry" };
    const k = (e as Record<string, unknown>).kind;
    if (typeof k !== "string" || k.length === 0 || k.length > 40) return { ok: false, reason: "entry without a kind" };
    const lower = a.toLowerCase();
    if (PROTECTED.has(lower)) return { ok: false, reason: "lists a protected address" };
    if (!out.includes(lower)) out.push(lower);
  }
  return { ok: true, addresses: out, updated: typeof b.updated === "string" ? b.updated.slice(0, 40) : null };
}

/** The new list kept after an import: the last good one plus what the feed adds, or null to refuse the update. */
export function mergeFeed(last: string[], fetched: string[]): { list: string[]; added: number } | { refused: string } {
  const have = new Set(last);
  const added = fetched.filter((a) => !have.has(a));
  if (last.length > 0 && added.length > MAX_NEW_PER_IMPORT) return { refused: "too many new entries at once" };
  const list = [...last, ...added];
  if (list.length > MAX_ENTRIES) return { refused: "too many entries" };
  return { list, added: added.length };
}
