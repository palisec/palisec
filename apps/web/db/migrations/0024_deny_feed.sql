-- Imported deny lists (for example New Jazz City's poisoner feed): the last good list per source. An update that
-- fails any check is refused and the last good list stays. Entries are only ever added by an import, never removed,
-- so a wrong, poisoned or missing feed can never loosen a decision. Additive: nothing existing changes.
CREATE TABLE IF NOT EXISTS deny_feeds (
  source text PRIMARY KEY,
  addresses jsonb NOT NULL DEFAULT '[]'::jsonb,
  feed_updated text,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  last_error_at timestamptz
);
