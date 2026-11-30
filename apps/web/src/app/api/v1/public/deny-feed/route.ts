import { connection } from "next/server";
import { HttpError, handle, ok, rateLimited } from "@/server/http";
import { denyFeedStatus, refreshFeed } from "@/server/deny-feed";

/** Imported deny lists: counts and times (no addresses beyond the feed's own public list). */
export const GET = handle(async (req) => {
  await connection();
  if (rateLimited(req, "deny-feed-read", 30)) throw new HttpError(429, "PS_RATE_001", "Too many requests", true);
  return ok({ feeds: await denyFeedStatus() });
});

/**
 * Refresh the imported deny lists now (also run hourly). Safe to call by anyone: an import only adds checked
 * entries, and a feed that is down or fails a check leaves the last good list in place.
 */
export const POST = handle(async (req) => {
  await connection();
  if (rateLimited(req, "deny-feed-refresh", 6)) throw new HttpError(429, "PS_RATE_001", "Too many requests", true);
  const r = await refreshFeed();
  return ok({ source: r.source, entries: r.kept, added: r.added, refused: r.refused });
});
