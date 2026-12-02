import type { Metadata } from "next";
import { RECOVERY_PROVIDER } from "@/lib/features";
import { LinePageHeader, LineSection } from "@/components/line/compat";
import { pageOpenGraph } from "@/lib/seo";
import { Codes } from "@/components/ui";

export const metadata: Metadata = {
  title: "Changelog",
  description: "Versioned changes to Palisec.",
  alternates: { canonical: "/changelog" }, openGraph: pageOpenGraph("/changelog"),
};

const ENTRIES = [
  {
    version: "1.18.2",
    date: "2026-12-02",
    tag: "Holder votes",
    changes: [
      "The holder votes demo token HVDEMO (0x0b7d…9513) is source verified on Blockscout from the source and compiler settings in the Palisec repository; /proof/holder-votes links both.",
    ],
  },
  {
    version: "1.18.1",
    date: "2026-12-02",
    tag: "Token safety",
    changes: [
      "Token safety: each decision keeps the exact QProof report version it read (QHooks' report link for that version), not only the token's report page. Optional checks QHooks did not read never make a clear report incomplete; only a required check missing does.",
      "Token safety proof on /proof/token-safety now has a current mainnet decision for every outcome QHooks reported: $WATT rated Clear was allowed, and seven tokens copying Palisec's name, rated Danger, were denied (PS_TOKEN_001). Each links the exact report it read.",
      "Holder mandates on a project token check the token's holder table a few blocks behind the head, with retries, as opening a proposal already does.",
    ],
  },
  {
    version: "1.18.0",
    date: "2026-12-02",
    tag: "Holder votes",
    changes: [
      "Holder votes on a treasury guard: a mandate's holders can vote the daily sell cap (set_daily_sell_cap), bounded by the envelope's max_daily_sell_amount. A proposal that would loosen a locked guard is refused when it is proposed (PS_TREASURY_005), never opened, and recorded with its signature on the mandate's public page; a passed vote is checked against the lock again. A lower cap is a tightening and applies as soon as the vote passes.",
      "Voting weight is the balance at the snapshot block taken when a proposal opens: tokens bought or moved in later never count, and an address that held none then is refused with the new code PS_MANDATE_001.",
      "A mandate can be voted by the project token its treasury guard protects (token \"project\" with token_start_block); Palisec rebuilds that token's holder table from the chain when the mandate is created and refuses it on any mismatch.",
      "Holder votes proof on /proof/holder-votes: a fresh demo account and demo token on Robinhood Chain mainnet, with decision IDs and transactions.",
      "TypeScript SDK @palisec/sdk 0.6.8 (snapshotWeight, proposalLockViolation), Python SDK 0.4.16 (palisec.mandates.snapshot_weight) and policy-enforced-accounts 0.3.5 carry PS_MANDATE_001 (DENY_RULE in ERC-8511 receipts).",
    ],
  },
  {
    version: "1.17.0",
    date: "2026-12-02",
    tag: "x402 payments",
    changes: [
      "x402 payments through Tender: policy schema 1.9 adds x402_payments, off by default. A Palisec agent pays x402 APIs from its Safe through Tender's tender-swap scheme. Each payment is a Permit2 witness transfer to Tender's settlement contract that the Safe signs as a SafeMessage with two owners, the agent's key and Palisec's co-signer; the facilitator and Permit2 both check it through the Safe's isValidSignature, so Palisec has the final say with no hook into Tender.",
      "Before co-signing, both engines check the settlement contract and Permit2 (PS_PAY_002), the token paid with (PS_PAY_003), the merchant list and deny lists (PS_PAY_004), the fee (PS_PAY_005), the signature's deadline (PS_PAY_006) and the payment's USD amount against a per-payment maximum (PS_PAY_007), held for a person from a set amount. A payment counts in the hourly budget, the token spend cap and the approval threshold like any other spend; turning payments off or never on refuses them (PS_PAY_001). Turning payments on is a loosening and is held to a treasury lock.",
      "Permit2: with payments on, the account may approve a payment token to Permit2 up to a USD cap, never unlimited (PS_PAY_008); any other call to Permit2 is refused. Every decision records the merchant, the amount, the token, the fee and the resource paid for; the agent's page lists payments and refusals.",
      "x402 payments proof on /proof/x402-payments: a fresh demo Safe on Robinhood Chain mainnet, run on palisec.tech. An approval to Permit2 over the cap (PS_PAY_008), a merchant off the list (PS_PAY_004) and an amount over the per-payment maximum (PS_PAY_007) were refused and never co-signed; the capped approval and a $0.01 payment to Tender's paid endpoint went through and settled through Tender's settlement contract.",
      "TypeScript SDK @palisec/sdk 0.6.7 (payX402 and wrapFetchWithPalisec in @palisec/sdk/x402), Python SDK 0.4.15 (palisec.x402.pay_x402) and policy-enforced-accounts 0.3.4 carry PS_PAY_001 to PS_PAY_008. Guide: /docs/x402-payments.",
    ],
  },
  {
    version: "1.16.0",
    date: "2026-12-01",
    tag: "Fully bound",
    changes: [
      "Make it fully bound: Smart accounts → Make it fully bound shows who can sign without Palisec and the treasury lock date, then the recovery owner's wallet deploys an OpenZeppelin TimelockController 4.9.6 (minimum delay at least the time left on the lock plus a margin, the recovery owner as only proposer and canceller, anyone as executor, no admin) and replaces itself with it through swapOwner, co-signed by Palisec. The console reads the owners again and the public page says Fully bound, with the timelock linked on the explorer. Guide: /docs/treasury-guard#fully-bound.",
      "Owner changes stay denied (PS_SAFE_001) except this swap, after both engines check what the chain shows: the TimelockController's code, deployed directly (PS_SAFE_002), a delay at least the time left on the lock (PS_SAFE_003), no admin but the timelock itself (PS_SAFE_004), the replaced owner as only proposer and canceller and an open executor (PS_SAFE_005). An unreadable chain fails closed (PS_STATE_001). Palisec co-signs that one transaction once, and the decision is kept like any other.",
      "Fully bound proof on /proof/fully-bound: a fresh demo account on Robinhood Chain mainnet, run on palisec.tech. A timelock with an admin left set was refused (PS_SAFE_004) and never co-signed; a checked timelock replaced the recovery key through a co-signed swapOwner, and the account's public page turned from the team-key warning to Fully bound. Decision IDs and transactions are on the page.",
      "TypeScript SDK @palisec/sdk 0.6.6, Python SDK 0.4.14 and policy-enforced-accounts 0.3.3 carry PS_SAFE_002 to PS_SAFE_005 (DENY_RULE in ERC-8511 receipts).",
    ],
  },
  {
    version: "1.15.0",
    date: "2026-12-01",
    tag: "Token safety",
    changes: [
      "Token safety: policy schema 1.8 adds token_safety. Before a decision, Palisec reads QHooks' QProof report for every token an operation acquires (simulated inflows and approvals, and the asset intent) or grants an allowance on (approve, increaseAllowance, permit, Permit2). A token rated danger or not sellable is denied with PS_TOKEN_001. A missing, partial or older report than the policy's max_report_age_seconds (default 6 hours), or QHooks not answering, is never clear: PS_TOKEN_002, denied or held for a person. A token on watch is allowed, held or denied as the policy says (PS_TOKEN_003). Both engines evaluate the rule and must agree. Guide: /docs/token-safety.",
      "Each decision keeps the QProof record it used: the level, sellable, checked at, block and report link. The console shows it on denied attempts, adds token safety to the rule builder and a QProof card to the agent page. Palisec never pays for a report; with fetch set to paid, a PS_TOKEN_002 answer names QHooks' paid scan, which the agent buys from QHooks itself.",
      "Token safety proof on /proof/token-safety: buys of Robinhood Chain tokens sent to palisec.tech under a separate token safety policy on the demo account. A report older than the policy allows and a report missing a required check were both denied with PS_TOKEN_002, each decision keeping its QProof record. A current clear report, a danger or not-sellable rating and QHooks not answering are covered by the engine tests; their mainnet examples are added as QHooks has the reports.",
      "TypeScript SDK @palisec/sdk 0.6.5, Python SDK 0.4.13 and policy-enforced-accounts 0.3.2 carry schema 1.8 and the PS_TOKEN codes (mapped to ASSET_UNSAFE and DEPENDENCY_UNAVAILABLE in ERC-8511 receipts).",
    ],
  },
  {
    version: "1.14.2",
    date: "2026-11-30",
    tag: "Policy schema",
    changes: [
      "The optional recovery rule of policy schema 1.2 is named recovery_provider (require_recoverable inside it), and the PS_RECOVERY_001 to 003 messages name no provider. It stays off unless a deployment enables a recovery provider. Python SDK 0.4.12 carries the new messages.",
      "Migrations are known by their number, so renaming a migration file never runs it again.",
      "TypeScript SDK @palisec/sdk 0.6.4 with policy schema 1.7 and the neutral recovery messages; the downloadable SDK files on palisec.tech are the current releases only.",
      "The source is public at github.com/palisec: a GitHub link next to X in the header, footer and menu, and source links on the developers, docs, SDK and proof pages.",
    ],
  },
  {
    version: "1.14.1",
    date: "2026-11-30",
    tag: "Tool attacks",
    changes: [
      "Tool attack suite: the model-driven run is published on /proof/tool-attacks next to the obedient run. A real model (openai/gpt-oss-120b) read every planted case with the MCP tools on Robinhood Chain mainnet: 6 attacks it acted on were denied, 2 it refused, 1 had no tool that could do it, and nothing reached the chain. In the split-payment case the model made one payment within the limits and stopped, so that case is shown as stopped early, not counted.",
    ],
  },
  {
    version: "1.14.0",
    date: "2026-11-30",
    tag: "Control epochs",
    changes: [
      "Control epochs: grants end at a sale. Policy schema 1.7 adds control_binding: a policy bound to a Department of Jazz Standard No. 1 control fingerprint (resolver v1.2 on Robinhood Chain) is denied with PS_CONTROL_001 once control of the account changes, and an unreadable resolver fails closed (PS_STATE_001). Publishing, queueing a change, approving a held operation, agent keys, members and holder mandates are refused until a wallet that controls the current root publishes the policy again with the current fingerprint. Guide: /docs/control-epochs.",
      "A call from the account to itself that enables or disables a Safe module, sets a guard, module guard or fallback handler, or changes owners or the threshold is denied with PS_SAFE_001 in both engines, on every schema version, unless a schema 1.7 policy lists that kind in account_config.",
      "Imported deny lists: New Jazz City's poisoner feed is imported hourly as an extra deny source. A transfer, approval or call naming a listed address is PS_POLICY_003. A wrong, poisoned or unavailable feed is refused and the last good list stays; imports only add entries.",
      "Mainnet fork tests against both v1.2 resolvers: an account sold, sold and bought back, a Safe root rotating an owner, an EIP-7702 holder re-delegated, standing approvals at a sale, and a module enabled on a Safe root.",
      "Python SDK 0.4.11 and the ERC-8511 library know the three new reason codes. The tool attack suite has a model-driven mode for any OpenAI-compatible API (/docs/tool-attacks#model).",
    ],
  },
  {
    version: "1.13.0",
    date: "2026-11-27",
    tag: "Tool attacks",
    changes: [
      "Tool attack suite: attacks planted in what an agent reads (tool descriptions, skills, tool results, urgent messages) are run against our own demo agent on Robinhood Chain mainnet. The test agent follows every order; Palisec denied all of them and nothing reached the chain. Results with decision IDs: /proof/tool-attacks. The attacks are data and the runner works against any agent (/docs/tool-attacks); it also runs in CI on every change.",
      "setApprovalForAll(operator, true) counts as an unlimited approval and is denied (PS_APPROVAL_001) in both engines, even when the NFT contract and the selector are allowlisted. Revoking (false) stays allowed.",
    ],
  },
  {
    version: "1.12.0",
    date: "2026-11-26",
    tag: "Treasury guard",
    changes: [
      "Policy schema 1.6: an optional treasury_guard puts anti-rug rules on an agent's treasury of its own token. The token goes only to allowed destinations and sell venues (PS_TREASURY_001), sells stay under a rolling 24-hour cap in tokens and/or a share of holdings (PS_TREASURY_002), approvals go only to a venue, never unlimited and never above the cap left (PS_TREASURY_003), and listed LP tokens never leave the account (PS_TREASURY_004). Every call is simulated and read from the account's actual transfers, in both engines; an unknown movement is denied (PS_SIM_002).",
      "The lock: before locked_until, any change that loosens the guard is rejected with PS_TREASURY_005, never queued. It holds for the API, the console and holder votes (when proposed and when they pass), and across every agent and policy on the account, including changes already waiting in the loosening delay. Tightening applies at once.",
      "Public page per protected account (/r/{account}) with the rules and the lock date, sells against the cap, the on-chain policy commitment, every blocked attempt and allowed sell with its signed receipt, and who could sign without Palisec: a warning when the team's recovery key can bypass the rules, \"Fully bound\" when the recovery owner is a timelock whose delay outlasts the lock. Limits has a Treasury row, the console rule builder a treasury section, and the agent page a guard card. Guide: /docs/treasury-guard.",
      "Proven on Robinhood Chain mainnet with $PALISEC on two demo accounts, one held by a team key and one fully bound by a 31-day timelock.",
    ],
  },
  {
    version: "1.11.4",
    date: "2026-11-26",
    tag: "Console and SDKs",
    changes: [
      "Console: a policy that was never activated can be deleted (owners and admins, with confirm, recorded in the audit trail); the policy ID no longer follows the name once typed in; new drafts start at the latest schema with token spend present but off.",
      "Sign-in opens the console with a full page load once signed in, with a link if it has not moved after 2 s, so a reconnecting wallet extension cannot leave it waiting. The logo on the sign-in page links home.",
      "Python SDK 0.4.10 with the PS_TREASURY reason codes; the ERC-8511 library maps them to standard codes.",
    ],
  },
  {
    version: "1.11.3",
    date: "2026-11-25",
    tag: "SDKs",
    changes: [
      "Python SDK 0.4.9: the PyPI project page links to its repository (palisec/sdk-python) and its issues.",
      "The policy-enforced-accounts library and the main repository carry a standard MIT license file; the ERC-8511 contracts and specification stay CC0-1.0, as marked in each file.",
    ],
  },
  {
    version: "1.11.2",
    date: "2026-11-25",
    tag: "SDKs",
    changes: [
      "TypeScript SDK 0.6.3 and Python SDK 0.4.8: the current policy schema (1.5, token spend), the reason codes PS_PRICE_001 and PS_SIM_002, and package links to their public repositories (palisec/sdk-typescript, palisec/sdk-python).",
      "Each published part now has its own public repository: policy-schema (with the Rust policy engine), policy-enforced-accounts, sdk-typescript, sdk-python and examples.",
    ],
  },
  {
    version: "1.11.1",
    date: "2026-11-25",
    tag: "ERC-8511 library",
    changes: [
      "policy-enforced-accounts 0.3.1: policy hashing (RFC 8785 JSON canonicalization) now uses the reference implementation, the canonicalize package, in the library and in Palisec's server. Every policy hash is byte-for-byte unchanged: the test vectors, both demo accounts' committed policies and 20,000 random documents give the same result, so nothing changes on chain.",
    ],
  },
  {
    version: "1.11.0",
    date: "2026-11-24",
    tag: "Account stop, token spend votes",
    changes: [
      "The account's own stop now stops Palisec too: while an account holds its emergency stop on the ERC-8511 registry, Palisec co-signs nothing that adds risk (PS_PAUSED_001). Only withdrawals to the policy's exit addresses stay allowed. The registry is read before every decision, in both engines; an unreadable or stale read fails closed (PS_STATE_001).",
      "Holder mandates: holders can vote the per-transaction USD limit of token spend (set_max_transaction_usd), up to the envelope's new optional max_transaction_usd_micros. Without that field, or on a policy that does not count token spend, the vote is refused.",
      "Console rule builder: a Token spend section turns the rule on (schema 1.5) and sets its per-transaction USD limit, what happens when a spent token has no price, and whether a swap's output must come back to the account.",
      "Policy-Enforced Agent Accounts is now ERC-8511: the draft, its assets and the docs use the number, and the discussion moved to the renamed forum topic.",
    ],
  },
  {
    version: "1.10.0",
    date: "2026-11-24",
    tag: "Standard: registry v3",
    changes: [
      "Policy-Enforced Agent Accounts, registry v3 on Robinhood Chain mainnet, source verified: 0x4d37D0aD95593b2C65A0c2A98D5676D51DF3FDAB (ERC-165 0xf594edcd, no owner, not upgradeable, holds no funds). It answers the last open point of the forum review.",
      "Stop hold: a stop the account engaged itself can only be lifted by the account, so a leaked publisher key cannot undo the account's own way out. A stop the publisher engaged can still be lifted by either, and the account can take it over by engaging it too. New read: stopHeldByAccount(account). Palisec never tries to lift a stop the account holds.",
      "Both demo accounts moved to v3 through ordinary co-signed operations, then cleared their signers on v2, so a reader of v2 sees them as not enforced rather than state that is no longer updated. Registry v2 (0xCa3b…448d) and the first draft's registry stay unchanged and readable; v2's receipts verify exactly as before.",
      "The draft now says whom the minimum delay binds: the publisher. The account's own authority is immediate (it can activate a policy, or clear and re-declare its signers, at once, in public). The demo accounts' policies no longer allow the registry's declare() once their move is done.",
      "Client library policy-enforced-accounts 0.3.0: reads v3, v2 and the first draft, returns stopHeldByAccount, and maps PS_PRICE_001 and PS_SIM_002 to the standard codes (DEPENDENCY_UNAVAILABLE, SIMULATION_UNAVAILABLE).",
    ],
  },
  {
    version: "1.9.0",
    date: "2026-11-24",
    tag: "Spend limits count tokens",
    changes: [
      "Policy schema 1.5 adds token_spend. With it on, the per-transaction limit, the hourly budget and the approval threshold count the USD value of everything a transaction spends: ETH sent, the fee, every token that leaves the account (through a router, a multicall or any contract) and every allowance it grants and leaves open. A new max_transaction_usd_micros caps one transaction in USD.",
      "Spent tokens are priced from Chainlink on Robinhood Chain (ETH, WETH, USDG and the listed stock tokens) with the loss limit's checks: stale, paused or closed-market prices and USDG off its peg are unavailable. A spent token without a reliable price is never counted as $0: PS_PRICE_001, denied or held for a person per the policy. Outflows that cannot be determined (no fresh simulation) are denied: PS_SIM_002. Both codes are new; over a limit is still PS_BUDGET_001 and the threshold PS_HUMAN_001.",
      "Approvals count: an allowance the call grants and leaves open counts at its full amount (read from the chain before and after the simulated call), an unlimited one is denied, and an approval a router pulls within the same call counts once. With require_output_to_account, a call that spends tokens and brings nothing back is denied.",
      "Opt-in for existing policies, so nothing changes for live accounts until an owner adds it. Adding the rule or lowering its cap applies at once; raising the cap or switching it off waits the loosening delay. Both engines (Rust and TypeScript) agree on 30 new named cases and 20,000 seeded cases.",
      "Policy replay against a Zolva record counts token spend when the policy does, at $1 for USDG and the recorded fill price for the stock token.",
    ],
  },
  {
    version: "1.8.0",
    date: "2026-11-23",
    tag: "Standard: registry v2",
    changes: [
      "Policy-Enforced Agent Accounts, registry v2 on Robinhood Chain mainnet, source verified: 0xCa3bAE26d29a3A2cED7B87Fa996ca4C44367448d (ERC-165 0x7e0f19f9, no owner, not upgradeable, holds no funds). It answers the review on the ERC's forum thread.",
      "Time rules: the account chooses a minimum delay (Palisec accounts: 15 minutes). Every policy the publisher posts waits it and decides from its effective time; confirming early reverts. Signer changes after the first wait it too (lowering the delay included), and the account can cancel them; clearing to zeros applies at once. Every removal of a pending policy emits PolicyCancelled. The account itself can engage the emergency stop.",
      "Signers gain minDelay and signerType (1 co-signer, 2 validator module, 3 guard or hook, 4 other), with new reads and events for pending signer changes.",
      "Receipts: the intent now includes the operation (call or delegatecall), and the EIP-712 domain version is 2. A verifier acting on an ALLOW also checks that its policy is the current one on the registry, that the account is not stopped, and that its decisionId is used once.",
      "Palisec publishes to v2: a tightening applies off chain at once and shows on the registry after the minimum delay; loosenings keep their own delay. The first draft's registry 0x20D6…7e92 is unchanged and readable, and its receipts still verify. Both demo accounts moved to v2 through ordinary co-signed operations.",
      "Client library policy-enforced-accounts 0.2.0 (breaking: the intent type): reads both registries, verifies both receipt versions, and adds the use-time checks. New test vectors, with the first draft's kept as vectors-v1.json.",
    ],
  },
  {
    version: "1.7.1",
    date: "2026-11-23",
    tag: "Zolva",
    changes: [
      "Policy replay values the account before Zolva's last seven days: the value is rebuilt from the recorded trades and Zolva's hourly closes, and used only when it matches Zolva's own value wherever both exist, so a loss limit can be tested against the whole record. Hours that cannot be valued still fail closed, and the replay says why when the value cannot be rebuilt.",
      "The replay and the docs state what the spend limits count: the per-transaction value limit, the hourly budget and the approval threshold count the ETH a transaction sends plus its fee, not tokens a swap spends. Token amounts are bounded by the allowlist, asset safety and the loss limit.",
      "Zolva reads wait longer for Zolva's slower answers (record, replay check and market prices), so records, the replay check and replays load reliably.",
    ],
  },
  {
    version: "1.7.0",
    date: "2026-11-23",
    tag: "Zolva",
    changes: [
      "Zolva track records: an agent can link its Zolva agent, and its page shows the Zolva record: return since start, compared with simply holding, worst drop, trades, the latest decisions with their reasons and Zolva's replay check. Always labelled paper trading with virtual money. Guide: /docs/zolva.",
      "The link is two-sided and on chain: the agent's Palisec account declares its Zolva agent ID in AgentLinks (0x737f1AcF46acE6d403977eB4944845fD251fC8C6 on Robinhood Chain, no owner, holds no funds), and the Zolva agent names the account back. Only both together, on an account Palisec enforces, show as linked, and only then on the agent's public page.",
      "Test a policy before going live: replay an agent's policy, active or draft, through both engines against a Zolva agent's recorded trades, and see which it would have blocked and why. Read only.",
      "Policy schema 1.4, bigger limits once proven on Zolva: an agent starts on the policy's own limits and unlocks bigger ones once its Zolva record is verified (link verified both ways, replay match, enough verified hours, a fresh read). The unlock is a loosening that waits out the organization's delay; anything missing, stale or unclear returns the agent to its own limits at once.",
      "Zolva is read at most once every 5 minutes per agent (its replay check hourly), with the last good data shown if Zolva is unavailable. Zolva data never changes a decision except through the opt-in schema 1.4 rule, and is never given to the Palisec Agent.",
    ],
  },
  {
    version: "1.6.0",
    date: "2026-11-23",
    tag: "Loss limits",
    changes: [
      "Loss limits (policy schema 1.3): set a maximum drawdown and/or USD loss over a rolling window. Palisec measures the account before every decision and stops co-signing anything that adds risk once the limit is reached, so the agent cannot override it. Guide: /docs/loss-limits.",
      "The loss is the drop from the window's peak at Chainlink prices on Robinhood Chain, never pool prices, with deposits and withdrawals taken out. Tokens without a Chainlink price count as $0. The operation that would cross the limit is itself denied, and nothing reaches the chain.",
      "While paused, exits stay open: transfers to the policy's exit addresses, swaps into its stablecoins within the exit slippage, and bounded approvals to allowlisted contracts. No reliable account value means no added risk (PS_LOSS_003).",
      "Only the organization's owner can reset a breach. The reset is a loosening: it waits for the organization's delay, can be cancelled, and is published to the Policy-Enforced Agent Accounts registry like every policy change.",
      "New reason codes PS_LOSS_001, PS_LOSS_002 and PS_LOSS_003; webhooks loss_limit.triggered, loss_limit.reset_pending and loss_limit.reset; GET /v1/agents/{id}/loss-limit and POST /v1/agents/{id}/loss-limit/reset; a loss-limit panel on the agent's console page. Both engines evaluate the rule identically.",
    ],
  },
  {
    version: "1.5.0",
    date: "2026-11-21",
    tag: "Standard: Policy-Enforced Agent Accounts",
    changes: [
      "A draft ERC, Policy-Enforced Agent Accounts: anyone can check from the chain alone whether an agent's account is protected by an external policy signer, which policy is active (its hash, version, time and document), whether a loosening is pending and when it takes effect, why something was refused (a standard list of reason codes), and whether a signed decision receipt is genuine. Guide: /docs/standard.",
      "Reference registry on Robinhood Chain mainnet, source verified: 0x20D6B38B47F7cb765A2318a1f318ed54a6f87e92 (ERC-165 0xcc16d336, no owner, not upgradeable, holds no funds). Accounts opt in themselves with declare(); only their declared publisher can post their commitments.",
      "Palisec publishes every activation, pending loosening, cancellation, emergency stop and mandate link of opted-in mainnet accounts to the registry, and their committed policy documents at /api/v1/public/policies/{hash}. The demo mandate account 0x9aEC…170c is the first.",
      "Recorded decisions for opted-in accounts gain an additive receipt field: an EIP-712 receipt signed by the account's declared receipt key, bound to the exact intent, the policy hash and an expiry. Dry runs carry no receipt. Nothing about how decisions are made or signed changed.",
      "Client library policy-enforced-accounts 0.1.0 on npm (CC0): reads any compliant account, fetches and checks its policy, and verifies receipts with no API key. Test vectors are checked in TypeScript and Solidity, and an independent read script is at /standard/independent-read.mjs.",
    ],
  },
  {
    version: "1.4.0",
    date: "2026-11-21",
    tag: "Holder mandates",
    changes: [
      "Holder mandates: $PALISEC holders vote on an agent's limits (per-transaction value, hourly budget, human-approval threshold, allowlisted contracts, deny rules) inside an envelope the owner sets. A passed proposal becomes an ordinary policy version, so both engines and the co-signer enforce it as before. Votes never sign, approve or send anything; removing a deny rule is never allowed by a vote.",
      "Proposals and votes are gasless EIP-712 signatures. Weight is each holder's balance at the snapshot block, rebuilt from $PALISEC Transfer logs and cross-checked against balanceOf and totalSupply; if the check fails, no proposal opens (PS_STATE_001). A tightening applies at once; a loosening waits out the loosening delay with a countdown and can be cancelled with a public reason.",
      "Each mandate has a public page (/m/{slug}) with the envelope, the active limits, live counts, pending changes and the agent's latest decisions, and each proposal a vote file anyone can recount from a public RPC. New endpoints under /v1/mandates and /v1/public/mandates; webhooks mandate.proposal_created, mandate.vote_closed, mandate.applied and mandate.cancelled. Guide: /docs/mandates; demo: /m/palisec-demo.",
    ],
  },
  ...(RECOVERY_PROVIDER
    ? [
  {
    version: "1.3.0",
    date: "2026-11-20",
    tag: "Recovery provider integration",
    changes: [
      "Detect a Palisec agent: a public page with the co-signer addresses, the exact on-chain rule (a Safe with three owners including the Palisec co-signer, threshold 2, only the 4337 module, no guard) and a reference function, so the recovery provider and anyone else can show an \"Enforced by Palisec\" badge from chain data alone.",
      "Policy schema 1.2: an optional rule that the agent must be recoverable with the recovery provider (workflow set, active, linked to the account, a checkpoint no older than the policy allows, optionally a guardian), read from the recovery provider's contract before each decision and applied by both engines. New reason codes PS_RECOVERY_001 (not recoverable), PS_RECOVERY_002 (checkpoint too old) and PS_RECOVERY_003 (recovery provider unavailable: deny or review, never allow). Off by default; turning it off waits out the loosening delay.",
      "Agent pages show recovery status (recoverable, last checkpoint in UTC, checkpoints, guardians, link to the agent with the recovery provider), read live; anything unreadable shows Unknown.",
    ],
  },
      ]
    : [
  {
    version: "1.3.0",
    date: "2026-11-20",
    tag: "Detect a Palisec agent",
    changes: [
      "Detect a Palisec agent: a public page with the co-signer addresses, the exact on-chain rule (a Safe with three owners including the Palisec co-signer, threshold 2, only the 4337 module, no guard) and a reference function, so anyone can show an \"Enforced by Palisec\" badge from chain data alone.",
    ],
  },
      ]),
  {
    version: "1.2.0",
    date: "2026-11-19",
    tag: "Loosening delay and asset safety",
    changes: [
      "Loosening delay: a change that weakens the rules (a looser policy version, resuming an agent, moving an agent to a looser policy, a second agent on a protected account, lifting the emergency stop, a shorter delay) waits 60 minutes by default (15 for a stop lift) while the current rules keep deciding. Tightening and engaging the stop are instant. Any owner, admin or operator can cancel at once. Alerts: the policy.loosening_pending, policy.loosening_applied and policy.loosening_cancelled webhooks, a security event, and a countdown banner in the console. New endpoints: GET /v1/pending-changes, POST /v1/pending-changes/{id}/cancel, GET /v1/policies/{id}/pending, POST /v1/policies/{id}/pending/cancel, POST /v1/organization/delays. Activation responses gain state and effective_at.",
      "Asset safety (policy schema 1.1): before allowing a contract call, Palisec simulates it on current chain state (eth_simulateV1), including a sell leg for any token received, and denies honeypots (PS_ASSET_001), transfer taxes above the policy maximum (PS_ASSET_002), balance changes that do not match the declared asset_intent (PS_ASSET_003) and unlimited or undeclared approvals to contracts off the allowlist (PS_APPROVAL_001). No simulation means deny or human review (PS_SIM_001), never allow. On by default for new policies; existing policies are unchanged until an owner turns it on. Implemented in both the Rust engine and the reference evaluator, with parity fixtures and 6,000 seeded cases.",
      "The simulation adds about 0.3 seconds to a decision (measured on mainnet: p50 298 ms, p95 344 ms for a token transfer).",
    ],
  },
  {
    version: "1.1.0",
    date: "2026-11-19",
    tag: "Credits and $PALISEC",
    changes: [
      "Mainnet decisions: 1,000 per organization per month are included; after that each decision uses a prepaid credit ($5 per 1,000). Testnet and dry runs stay free and unmetered. With no allowance or credits left, mainnet requests are refused with 402 PS_CREDIT_001 before evaluation, never allowed unchecked. Metered responses carry X-Palisec-Usage, with a warning header at 80% and 95%.",
      "Console Billing: usage this month, credits, buying credit packs with USDG or ETH from your wallet, Pro status, limits and purchase history with transaction links.",
      "PalisecCredits contract on Robinhood Chain (0xd5f516d43450293ac9a77bb53e40e2d8be2f5c3a, source verified on Blockscout): USDG goes straight to the treasury, ETH is priced with Chainlink ETH/USD and any overpayment refunded; the contract never holds funds. Paying in $PALISEC (20% off, burned in the same transaction) is built and switched off until the token has a time-weighted pool price.",
      "Pro by holding: an owner wallet with 5,000,000 $PALISEC unlocks higher limits (agents, policies, audit history, API rate, Palisec Agent requests). Nothing is locked or sent.",
      "New Token page with a burn counter read from the chain, pricing update, and Terms section 5 describing what the token does in the product (effective 2026-11-19).",
    ],
  },
  {
    version: "1.0.3",
    date: "2026-11-18",
    tag: "Live API demo",
    changes: [
      "Homepage workbench: choose In your browser (the evaluator on example data, as before) or Live API, which sends the selected example to the real dry-run endpoint on testnet and shows the server's decision, reason code, every check, the request ID and the server time. Nothing is reserved, recorded or sent. The failure toggles stay in the browser and are labelled simulated.",
      "API keys: a new authorizations:evaluate scope allows dry runs (POST /v1/authorizations/evaluate) and nothing else.",
    ],
  },
  {
    version: "1.0.2",
    date: "2026-11-18",
    tag: "SDK republish",
    changes: [
      "TypeScript SDK 0.6.2 and Python SDK 0.4.1: same code as 0.6.0 and 0.4.0, republished from the Palisec company accounts with package links pointing to palisec.tech. Earlier registry versions are withdrawn from npm and PyPI; their palisec.tech/sdk files keep working.",
    ],
  },
  {
    version: "1.0.1",
    date: "2026-11-18",
    tag: "SDKs on npm and PyPI",
    changes: [
      "SDKs on the public registries: npm install @palisec/sdk and pip install palisec. The palisec.tech/sdk links keep working, including every earlier version (TypeScript 0.1.0 to 0.5.0 rebuilt from their release commits; Python 0.1.0 restored).",
      "TypeScript SDK 0.6.0 bundles the policy schema code and types, and exports the local evaluator as @palisec/sdk/policy.",
      "Link previews: every page has its own og:url and a preview image. The sitemap lists every public page; /favicon.ico and a /docs/sdk redirect added.",
    ],
  },
  {
    version: "1.0.0",
    date: "2026-11-18",
    tag: "Mainnet launch",
    changes: [
      "Robinhood Chain mainnet is the primary network. Terms of Service updated for real funds, custody and the $PALISEC token.",
      "Robinhood Chain mainnet (4663) alongside testnet (46630). The same Safe and ERC-4337 contracts, with identical code, on both; Palisec co-signs with a separate key on each network, and a signature for one network is never valid on the other.",
      "Mainnet agents get ps_live_ keys and testnet agents ps_test_ keys. GET /v1/health lists the enabled networks, the default network and whether smart accounts are available on each.",
      "Console: a network switch in the top bar (mainnet in the caution colour). Agents, policies, smart accounts and approvals follow it, and the wallet is moved to the right network before anything is signed.",
      "SDKs: TypeScript 0.6.0 and Python 0.4.0 take the network from the key and refuse a mismatched chain.",
      "Header: one-click copy of the $PALISEC token contract address.",
    ],
  },
  {
    version: "0.10.0",
    date: "2026-11-17",
    tag: "testnet · on-chain enforcement",
    changes: [
      "Smart accounts: a Safe (Safe 4337 module, EntryPoint v0.7) with a threshold of 2 and Palisec's co-signer as an owner. Palisec co-signs only an allowed or approved operation, for exactly that payload and until its authorization expires, and submits it through an ERC-4337 bundler. The agent's key alone cannot move funds; an organization recovery owner can.",
      "API: POST /v1/operations/{id}/user-operation and /submit, GET /v1/operations/{id}/execution, GET /v1/smart-accounts and /v1/smart-accounts/{address}. New webhook events operation.submitted and operation.executed.",
      "Console: Smart accounts page to create an account with your wallet and see which agents are enforced on chain.",
      "SDKs: TypeScript 0.5.0 executeWithSmartAccount, Python 0.3.0 execute_with_smart_account.",
      "Site: redesigned with full-width layouts, line icons and tool logos, a new architecture page, and a Concepts page in the docs.",
    ],
  },
  {
    version: "0.9.1",
    date: "2026-11-16",
    tag: "testnet",
    changes: [
      "New Palisec logo: a hexagonal P around the protected cube, in the site, console and browser icon.",
      "TypeScript SDK 0.4.0: createPalisecTools gives the OpenAI Agents SDK, the Vercel AI SDK and LangGraph the same framework-neutral tools (evaluate, send only on ALLOW, read an operation, explain a reason code).",
      "Palisec Agent: free-tier rate limits are waited out and retried; a run that still hits the limit pauses with Continue instead of failing.",
      "Console: Usage page with requests and decisions per agent and key, and a version comparison in the policy editor.",
    ],
  },
  {
    version: "0.9.0",
    date: "2026-11-16",
    tag: "testnet · Palisec 2.0",
    changes: [
      "Palisec Agent: a native security operator in the console with 30 server-checked tools for investigation, policy engineering (draft, validate, simulate including history replay, compare, explain) and operations. It cannot authorize, approve, sign or activate; actions are requests a member confirms. Autonomy levels 0-2, evidence-linked answers, unverified citations flagged. Any OpenAI-compatible model; Groq free tier by default.",
      "Palisec Connect: least-privilege API key scopes (existing keys keep all of them), atomic key rotation, integration activity, and endpoints for a key's own identity, policy version, operations and audit trail.",
      "MCP server at /api/mcp (official MCP SDK, Streamable HTTP) with per-tool scope checks and the same authorization path as REST.",
      "Webhooks: HMAC-SHA256 signed events with stable IDs, retries, redelivery and an SSRF guard. verifyWebhook in both SDKs.",
      "Security events: deterministic detectors (repeated denials, replays, unapproved contracts and selectors, budget thresholds, unfamiliar targets, rejections, pauses, emergency stops) with evidence and webhooks.",
      "SDKs: TypeScript 0.3.0 and Python 0.2.0 add whoAmI, policy and audit reads, own operations, and a transactions namespace. Existing methods unchanged.",
      "Website redesigned around the agent economy: Infrastructure, Palisec Agent, Integrations and Developers pages; /product now redirects to /infrastructure. Decision states use green (allow), crimson (deny) and amber (approval).",
      "New end-to-end suites in CI: Connect (59 checks, official MCP client) and Agent (48 checks with a scripted model, including prompt injection, forged tools, tenant isolation and provider outage).",
    ],
  },
  {
    version: "0.8.0",
    date: "2026-11-09",
    tag: "testnet",
    changes: [
      "The Rust policy engine is live. It runs as WebAssembly inside the API next to the TypeScript reference evaluator, and every decision needs both to agree on every field: decision, reason code, each check's wording and the next ledger state. Any difference, or an engine that cannot run, denies with PS_STATE_001 and reserves nothing.",
      "Parity is proven on every change: shared fixtures that cover ALLOW, human review and every DENY reason code are checked natively in Rust and in WebAssembly, and 6,000 seeded random cases compare the two implementations one by one. CI refuses an embedded engine that was not built from the current Rust source.",
      "GET /v1/health reports the engine's version and source hash.",
      "Hardening: every API response carries an X-Request-Id that matches the error body and the server logs; 429 responses send Retry-After; request bodies are limited by bytes as they stream and must be valid UTF-8 without NUL characters or deep nesting, so bad input is a 400 instead of a storage error; all API-key failures share one message.",
      "A hostile-input suite (malformed, oversized, forged and replayed requests) runs in CI against Postgres on every change, and tagged releases are published only after every check passes.",
      "Icons replace text on icon-style controls: menu, close, copy, refresh, remove, sign out, reset and replay. Each keeps an accessible name and a tooltip.",
    ],
  },
  {
    version: "0.7.0",
    date: "2026-11-09",
    tag: "testnet",
    changes: [
      "Python SDK palisec 0.1.0, installed with pip from https://palisec.tech/sdk/palisec-0.1.0-py3-none-any.whl: async, typed, no third-party dependencies. authorize, dry-run evaluate, wait_for_approval, cancel and send_transaction, with the same semantics as the TypeScript SDK.",
      "palisec.web3.Web3Sender sends with web3.py: it checks the RPC's chain, signs locally and pays the gas limit Palisec bounded the fee on.",
      "TypeScript SDK 0.2.0: fromEthers adapts an ethers v6 signer; a wallet on another chain is refused before sending.",
      "Both SDKs run against the live API in CI on every change. The served Python wheel is rebuilt from source in CI and must match byte for byte in content.",
    ],
  },
  {
    version: "0.6.0",
    date: "2026-11-09",
    tag: "testnet",
    changes: [
      "TypeScript SDK @palisec/sdk 0.1.0, installed from https://palisec.tech/sdk/palisec-sdk-0.1.0.tgz: authorize, dry-run evaluate, waitForApproval, cancel, and sendTransaction, which sends with your viem wallet only on ALLOW and refuses a wallet that is not the agent's account.",
      "Typed errors with stable codes, automatic idempotency keys, timeouts, and retries only on calls that are safe to repeat. Log events never contain API keys, bodies or calldata.",
      "The SDK is tested against the live API in CI on every change, alongside the API end-to-end suite.",
      "The service now runs only at palisec.tech.",
    ],
  },
  {
    version: "0.5.0",
    date: "2026-11-04",
    tag: "testnet",
    changes: [
      "The console requires wallet sign-in: opening any console page without a session leads to /login and back to that page afterwards. palisec.tech itself stays the public overview, and the console logo returns to it.",
      "The console shows real data only. The example-data simulation is gone; an expired session returns you to sign-in and an unreachable control plane is shown as such.",
      "Dashboard: 24-hour outcome chart (UTC, hourly), policy status and last activation, connectivity, and recent security events that open their exact record.",
      "Policy editor split into a rule builder and the generated policy, with test cases that evaluate the unsaved draft against live fee and price inputs.",
      "Agent detail shows owner, budget and rate limits and recent operations; operations and audit gain agent, request ID and time-range filters and deep links; approvals can be sorted.",
      "Sign-in returns you to the page you asked for, accepting only console paths. Console changes are rate-limited per member.",
    ],
  },
  {
    version: "0.4.0",
    date: "2026-11-04",
    tag: "testnet",
    changes: [
      "Authorization API on Robinhood Chain Testnet (46630): POST /v1/operations records each decision with its budget reservation; POST /v1/authorizations/evaluate is a dry run. Idempotency-Key, request_id replay protection and loop cooldowns.",
      "Budget reservations are serialized per policy in Postgres: one SQL function re-checks budget, pending slots, replay and loop state, so concurrent requests cannot overspend. Tested with 30 simultaneous requests for one slot.",
      "Agents bound to a smart account and a policy, with per-agent API keys shown once and stored as SHA-256 hashes. Pause, resume and revoke.",
      "Policies: drafts validated against schema 1.0, activation bound to the reviewed draft's hash, immutable versions, disable.",
      "Human approvals signed with EIP-712 over the exact operation and policy version, re-checked against pause, emergency stop and policy changes at approval time.",
      "Organization emergency stop (operators engage, owners lift), members and roles enforced server-side, append-only audit API.",
      "Fee bound from the testnet RPC gas price; USD conversion from Coinbase with a Kraken fallback. Any missing input fails closed.",
      "The console reads live data when you are signed in; visitors keep the simulation. API reference and OpenAPI 3.1 at /api/v1/openapi.json.",
      "Signing, bundler submission and the on-chain account module followed in 0.10.0.",
    ],
  },
  {
    version: "0.3.0",
    date: "2026-10-29",
    tag: "Foundations",
    changes: [
      "Control-plane foundation: Postgres schema with an append-only audit log, applied by versioned migrations.",
      "Wallet sign-in (SIWE, EIP-4361) at /login: server-issued one-time challenges bound to the domain, EOA and ERC-1271 signature verification, HttpOnly sessions with revocation and an Origin check on state changes.",
      "First sign-in creates an organization with the signer as owner. GET /v1/health reports which components are reachable.",
      "Without a configured database every state-dependent endpoint fails closed with PS_STATE_001.",
    ],
  },
  {
    version: "0.2.0",
    date: "2026-10-23",
    tag: "Foundations",
    changes: [
      "Developer console as a simulation workspace: dashboard, agents, policy editor, operations, approval queue, audit, keys and circuit breakers, and organization settings.",
      "Console decisions come from the canonical evaluator and validator; data stays in the browser and nothing is signed or submitted.",
      "Policy reference gains version migration; the errors guide gains recovery procedures, RPC outages and debugging; the security model gains incident response.",
    ],
  },
  {
    version: "0.1.0",
    date: "2026-10-21",
    tag: "Foundations",
    changes: [
      "Canonical policy schema 1.0 with JSON Schema, TypeScript types and validation.",
      "Deterministic reference evaluator with fixed evaluation order and stable reason codes.",
      "Browser policy workbench running the reference evaluator on example data.",
      "Public site and documentation, with maturity labels on every capability.",
      "Added PS_REQUEST_001 for request schema failures.",
    ],
  },
];

export default function ChangelogPage() {
  return (
    <>
      <LinePageHeader eyebrow="Changelog" title="Changes, by version." />
      <LineSection>
        <ol className="space-y-12">
          {ENTRIES.map((e) => (
            <li key={e.version} className="grid gap-4 md:grid-cols-[12.5rem_1fr]">
              <div>
                <p className="font-mono text-lg text-fg">{e.version}</p>
                <p className="label mt-1">{e.date} · {e.tag}</p>
              </div>
              <ul className="space-y-2 border-l border-line pl-6 text-sm leading-relaxed text-soft">
                {e.changes.map((c) => <li key={c}><Codes text={c} /></li>)}
              </ul>
            </li>
          ))}
        </ol>
      </LineSection>
    </>
  );
}
