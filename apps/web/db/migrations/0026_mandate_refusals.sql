-- Holder votes on a treasury guard: a signed proposal that would loosen a locked guard never opens. It is
-- refused when proposed and kept here, with its signature and reason code, so the refusal is public and
-- checkable (the proposer's EIP-712 signature recovers from the stored fields). One row per proposer and nonce.

CREATE TABLE mandate_refusals (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mandate_id         uuid NOT NULL REFERENCES mandates (id) ON DELETE CASCADE,
  title              text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  change             jsonb NOT NULL,
  proposer           text NOT NULL CHECK (proposer ~ '^0x[0-9a-f]{40}$'),
  proposer_signature text NOT NULL,
  nonce              text NOT NULL,
  reason_code        text NOT NULL,
  message            text NOT NULL,
  policy_version     integer NOT NULL,
  refused_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (mandate_id, proposer, nonce)
);
CREATE INDEX mandate_refusals_recent ON mandate_refusals (mandate_id, refused_at DESC);
