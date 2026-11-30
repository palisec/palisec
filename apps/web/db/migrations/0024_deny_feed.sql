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

-- Control binding: the control epoch (the live control fingerprints of the organization's bound accounts) a pending
-- change was queued under. A change applies only in the epoch it was queued in; one queued before a sale is
-- cancelled when it comes due. Null: queued with no bound account (or the tag was never written: then cancelled
-- if the organization is bound when it comes due).
ALTER TABLE pending_changes ADD COLUMN IF NOT EXISTS control_epoch text;
