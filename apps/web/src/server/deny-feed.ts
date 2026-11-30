import "server-only";
import { db } from "./db";
import { logEvent } from "./http";
import { mergeFeed, parseFeed } from "@/lib/deny-feed-check";

/*
 * Imported deny lists. Each source is fetched on a schedule and checked before it is kept: the right chain, a
 * well-formed list of addresses, no protected address, and no sudden flood of new entries. A source that is down,
 * malformed or fails a check changes nothing: the last good list stays. An import only ever adds entries (an entry
 * missing from a later fetch stays listed), so the feed can only make decisions stricter, never looser.
 */

export const NJC_FEED = {
  source: "njc-poisoner",
  url: "https://njc-tx-explain.departmentofjazz.workers.dev/guard/blocklist",
  chainId: 4663,
} as const;

const MAX_BYTES = 1_000_000;

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { accept: "application/json" }, cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error("too large");
  return JSON.parse(text);
}

/** Fetches, checks and keeps one source. Never throws; reports what happened. */
export async function refreshFeed(feed: typeof NJC_FEED = NJC_FEED) {
  const [row] = await db()`SELECT addresses FROM deny_feeds WHERE source = ${feed.source}`;
  const last = (row?.addresses as string[] | undefined) ?? [];
  const fail = async (reason: string) => {
    await db()`
      INSERT INTO deny_feeds (source, last_error, last_error_at) VALUES (${feed.source}, ${reason}, now())
      ON CONFLICT (source) DO UPDATE SET last_error = excluded.last_error, last_error_at = now()`;
    logEvent("warn", "deny_feed.refused", { source: feed.source, reason });
    return { source: feed.source, kept: last.length, added: 0, refused: reason };
  };
  let body: unknown;
  try {
    body = await fetchJson(feed.url);
  } catch (e) {
    return fail(`unavailable: ${e instanceof Error ? e.message.slice(0, 80) : "error"}`);
  }
  const parsed = parseFeed(body, feed.chainId);
  if (!parsed.ok) return fail(parsed.reason);
  const merged = mergeFeed(last, parsed.addresses);
  if ("refused" in merged) return fail(merged.refused);
  await db()`
    INSERT INTO deny_feeds (source, addresses, feed_updated, fetched_at) VALUES (${feed.source}, ${JSON.stringify(merged.list)}::text::jsonb, ${parsed.updated}, now())
    ON CONFLICT (source) DO UPDATE SET addresses = excluded.addresses, feed_updated = excluded.feed_updated, fetched_at = now(), last_error = NULL`;
  return { source: feed.source, kept: merged.list.length, added: merged.added, refused: null };
}

let cache: { at: number; list: string[] } | null = null;

/** Every imported address (lowercase), for the engines. Undefined when nothing was ever imported. */
export async function denyFeedInput(): Promise<string[] | undefined> {
  if (cache && Date.now() - cache.at < 300_000) return cache.list.length ? cache.list : undefined;
  const rows = await db()`SELECT addresses FROM deny_feeds`;
  const list = [...new Set(rows.flatMap((r) => (r.addresses as string[]) ?? []))];
  cache = { at: Date.now(), list };
  return list.length ? list : undefined;
}

/** Public status: counts and times only. */
export async function denyFeedStatus() {
  const rows = await db()`SELECT source, jsonb_array_length(addresses) AS entries, feed_updated, fetched_at, last_error, last_error_at FROM deny_feeds`;
  return rows.map((r) => ({ source: r.source, entries: Number(r.entries), feed_updated: r.feed_updated, fetched_at: r.fetched_at, last_error: r.last_error, last_error_at: r.last_error_at }));
}
