-- Opt the fully bound demo smart account on mainnet (the account on /proof/fully-bound, its recovery owner now a
-- timelock) into policy publishing, so its policy and treasury guard are committed on the ERC-8511 registry once the
-- account declares Palisec there. Additive: nothing existing changes.
INSERT INTO peaa_accounts (agent_id)
SELECT DISTINCT ON (lower(account)) id FROM agents
WHERE chain_id = 4663 AND status <> 'revoked'
  AND lower(account) = '0x723e34aa07955a23c224bcd47bf2fb1d1e54c529'
ORDER BY lower(account), created_at DESC
ON CONFLICT DO NOTHING;
