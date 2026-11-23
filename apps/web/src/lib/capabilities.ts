/**
 * Single source of truth for what exists today. Every page that describes a capability
 * reads its status from here, so the site cannot drift into claiming unbuilt features.
 */
export type Maturity = "local" | "service" | "specified" | "planned";

export const MATURITY_LABEL: Record<Maturity, string> = {
  local: "Available · local simulation",
  service: "Built · control plane",
  specified: "Specified · on the roadmap",
  planned: "Planned",
};

/** The one-word form shown on badges; the full label stays available as the accessible name. */
export const MATURITY_SHORT: Record<Maturity, string> = {
  local: "In browser",
  service: "Built",
  specified: "Specified",
  planned: "Planned",
};

export interface Capability {
  id: string;
  name: string;
  maturity: Maturity;
  note: string;
}

export const CAPABILITIES: Capability[] = [
  { id: "schema", name: "Canonical policy schema 1.0", maturity: "local", note: "JSON Schema and TypeScript types; validated in the browser workbench." },
  { id: "simulator", name: "Deterministic local simulator", maturity: "local", note: "Runs the evaluation order on example data. Never signs or broadcasts. The homepage workbench's Live API mode sends the same examples to the real dry-run endpoint on testnet instead, through a server-held evaluate-only key; nothing is reserved or recorded." },
  { id: "engine", name: "Rust policy engine", maturity: "service", note: "Runs as WebAssembly in the API next to the TypeScript reference evaluator. Every decision needs both to agree on every field; any difference, or an engine that cannot run, denies with PS_STATE_001. Parity is tested on shared fixtures and 6,000 random cases on every change." },
  { id: "reservations", name: "Atomic budget reservations", maturity: "service", note: "Postgres ledger serialized per policy: one SQL function re-checks budget, pending slots, replay and loop state before recording." },
  { id: "enclave", name: "TEE-backed signing (AWS Nitro)", maturity: "specified", note: "Policy-bound signing with no arbitrary-signing interface." },
  { id: "account", name: "Smart-account enforcement (Safe + 4337 module)", maturity: "service", note: "Mainnet and testnet: a Safe whose threshold is 2 and whose owners include PALISEC's co-signer, the agent's key and an organization recovery owner. PALISEC co-signs only an allowed or approved operation, for exactly that payload and until its authorization expires, and submits it through an ERC-4337 bundler. The agent's key alone cannot move funds. Co-signer keys are server-held, one per network (moving them into an attested enclave is on the roadmap). First live mainnet execution verified on 2026-11-18." },
  { id: "identity", name: "Wallet sign-in and sessions", maturity: "service", note: "SIWE challenge and verify, HttpOnly sessions, organizations, members and roles enforced server-side." },
  { id: "api", name: "Authorization API", maturity: "service", note: "Agents, API keys, policy versions, evaluate, operations with idempotency, approvals and audit. Mainnet (4663) with ps_live_ keys and testnet (46630) with ps_test_ keys. Allowed operations can be executed through a PALISEC smart account." },
  { id: "approvals", name: "Human approvals", maturity: "service", note: "Approvers sign EIP-712 data bound to the exact operation and policy version with their own wallet." },
  { id: "sdk-ts", name: "TypeScript SDK (viem, ethers)", maturity: "service", note: "@palisec/sdk 0.6.2 on npm (also served from palisec.tech): typed decisions and errors, idempotent retries, approval waiting, sending with viem or ethers only on ALLOW, and executeWithSmartAccount for on-chain enforcement." },
  { id: "sdk-py", name: "Python SDK", maturity: "service", note: "palisec 0.4.1 on PyPI (also served from palisec.tech): async, no dependencies, same semantics as the TypeScript SDK, a web3.py adapter and execute_with_smart_account. Tested against the live API." },
  { id: "agent", name: "PALISEC Agent (native)", maturity: "service", note: "Security intelligence, policy engineering and operations assistance over real records, through 30 server-checked tools. Cannot authorize, approve, sign or activate: actions are requests a member confirms. Model: any OpenAI-compatible provider (Groq free tier by default); investigations also run without a model." },
  { id: "security-events", name: "Security events", maturity: "service", note: "Deterministic detectors over the authoritative records (repeated denials, replays, unapproved contracts and methods, budget thresholds, unfamiliar targets, rejections, pauses, emergency stops), each with evidence." },
  { id: "mcp", name: "MCP server", maturity: "service", note: "Official MCP TypeScript SDK, Streamable HTTP at /api/mcp. API key with the mcp scope; each tool checks its own scope; same authorization path as REST. No activation, approval or signing tools." },
  { id: "integrations", name: "Integrations and scoped keys", maturity: "service", note: "Registered agents with least-privilege key scopes, atomic rotation, revocation, framework metadata and activity." },
  { id: "webhooks", name: "Webhooks", maturity: "service", note: "HMAC-SHA256 signed events with stable IDs, retries and redelivery; public HTTPS endpoints only. Verification helpers in both SDKs." },
  { id: "framework-adapters", name: "Framework tools (OpenAI Agents SDK, LangGraph, Vercel AI SDK)", maturity: "service", note: "createPalisecTools in @palisec/sdk 0.4.0 and later: framework-neutral JSON-schema tools (evaluate, send only on ALLOW, read, explain) accepted by each framework's tool API. Unit-tested; MCP-capable frameworks can use the MCP server." },
  { id: "credits", name: "Decision credits and Pro by holding", maturity: "service", note: "1,000 mainnet decisions per organization per month included, then prepaid credits bought on chain with USDG or ETH through the PalisecCredits contract (verified on Blockscout; funds go straight to the treasury, the contract holds none). With nothing left, mainnet requests are refused (402 PS_CREDIT_001), never allowed unchecked. Owners holding 5,000,000 $PALISEC get Pro limits. Paying in $PALISEC (burned in the same transaction) opens once the token has a time-weighted pool price." },
  { id: "loosening-delay", name: "Loosening delay", maturity: "service", note: "Changes that weaken the rules (looser policy versions, agent resume or move, a second agent on a protected account, emergency-stop lift, shorter delays) wait 60 minutes by default (15 for a stop lift) while the current rules keep deciding; tightening is instant. Cancel at once from the console or the API; webhook, security event and console countdown when a change is pending." },
  { id: "asset-safety", name: "Asset safety before co-signing", maturity: "service", note: "Policy schema 1.1. Each contract call is simulated on current Robinhood Chain state with eth_simulateV1 (the chain's own RPC), including a sell leg for received tokens; honeypots, high transfer taxes, unlimited or undeclared approvals to unknown contracts and balance changes beyond the declared asset_intent are denied, in both engines. No simulation: deny or human review. On by default for new policies. Round-trip loss is measured when the pool is Uniswap-V2-style; third-party threat feeds are not used." },
  { id: "recovery", name: "recovery provider integration (read-only)", maturity: "service", note: "Public on-chain rule and reference function to detect an agent enforced by Palisec (/docs/detect). Policy schema 1.2 rule \"must be recoverable with the recovery provider\" (PS_RECOVERY_001/002/003) read from the recovery provider's ledger contract before each decision in both engines, and recovery status on agent pages. PALISEC never signs for the recovery provider. The recovery score comes from the recovery provider's public badge, and shows Unknown when the recovery provider has none." },
  { id: "loss-limits", name: "Loss limits", maturity: "service", note: "Policy schema 1.3, off by default. A maximum drawdown and/or USD loss over a rolling window (1 hour to 7 days), measured from the window's peak with deposits and withdrawals taken out, at Chainlink prices on Robinhood Chain (never pool prices). Once reached, Palisec stops co-signing anything that adds risk (PS_LOSS_001/002) or holds it for review; exits to the owner's addresses and swaps into the policy's stablecoins stay allowed. No reliable value means no added risk (PS_LOSS_003). Only the owner can reset, as a delayed loosening. Proven on mainnet on 2026-11-22 (/docs/loss-limits)." },
  { id: "zolva", name: "Zolva track records (paper trading)", maturity: "service", note: "An agent links its Zolva agent; its Palisec account declares the Zolva agent ID on chain (AgentLinks 0x737f…C8C6, no owner) and the link counts once Zolva names the account back. The record (return since start, vs holding, worst drop, trades, decisions with reasons, Zolva's replay check) shows on the agent's page, and on its public page once linked both ways, always labelled paper trading. Read at most every 5 minutes per Zolva agent; display only. Policy replay against a Zolva agent's recorded trades (both engines, read only). Policy schema 1.4: bigger limits once proven on Zolva, after the loosening delay, failing closed to the policy's own limits (/docs/zolva)." },
  { id: "mandates", name: "Holder mandates", maturity: "service", note: "$PALISEC holders vote on an agent's limits (per-transaction value, hourly budget, approval threshold, allowlisted contracts, deny rules) inside an owner-set envelope. Gasless EIP-712 proposals and votes; weight is the balance at a snapshot block rebuilt from Transfer logs and cross-checked on chain (fail closed). A passed tightening applies at once, a loosening waits out the loosening delay and can be cancelled with a public reason. Public page per mandate (/m/{slug}) and a vote file anyone can recount. Proven on mainnet on 2026-11-20 (/docs/mandates)." },
  { id: "standard", name: "Policy-Enforced Agent Accounts (draft ERC)", maturity: "service", note: "Reference registry v2 on mainnet (0xCa3b…448d, source verified, ERC-165 0x7e0f19f9): opted-in accounts declare Palisec's co-signer, publisher and receipt keys with a minimum delay (15 minutes for Palisec accounts) and a signer type; every policy Palisec posts and every later signer change waits that delay, and the account itself can stop. Palisec publishes each policy, pending change, cancellation, stop and mandate link there, with the committed documents served by hash. Recorded decisions carry an EIP-712 receipt (domain version 2, intent includes call or delegatecall); verifiers acting on one check the current policy, the stop and a single use. The first draft's registry (0x20D6…7e92) stays readable. Client library policy-enforced-accounts on npm; test vectors and an independent read script on /docs/standard." },
  { id: "console", name: "Developer console", maturity: "service", note: "Wallet sign-in, then agents, policies with a rule builder and test cases, approvals, audit and emergency controls on mainnet and testnet. Real data only." },
];

export const capability = (id: string) => CAPABILITIES.find((c) => c.id === id)!;
