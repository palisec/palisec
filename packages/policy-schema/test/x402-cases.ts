/**
 * Named cases for x402 payments (schema 1.9): a Permit2 witness transfer to Tender's settlement contract that the
 * account signs, and the one capped Permit2 approval payments need. Both engines run them (see the engine parity test).
 */
import { EMPTY_STATE, PERMIT2_ADDRESS, TENDER_SETTLEMENT, type AssetSimulation, type Environment, type Intent, type LedgerState, type Policy, type X402Payment, type X402Payments } from "../src";
import { ACCOUNT, NOW, RECIPIENT, STOCK, USDG, USED_90, env as spendEnv, prices, sim, spendPolicy } from "./spend-cases";
import { GUARD, PROJECT } from "./treasury-cases";

export const MERCHANT = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
const OTHER = "0x1234123412341234123412341234123412341234";
const APPROVE = "0x095ea7b3";
const word = (v: string | bigint) => (typeof v === "bigint" ? v.toString(16) : v.slice(2).toLowerCase()).padStart(64, "0");
const usd = (cents: number) => String(BigInt(cents) * 10_000n);

export const PAY_RULE: X402Payments = {
  enabled: true,
  rail: "tender",
  tokens: [USDG],
  merchants: [MERCHANT],
  max_payment_usd_micros: usd(500), // $5 a payment, fee included
  review_above_usd_micros: usd(200), // held for a person from $2
  max_fee_usd_micros: usd(10), // $0.10 fee
  max_deadline_seconds: 300,
  max_allowance_usd_micros: usd(30000), // $300 left approved to Permit2
};

/** The token spend policy without its own USDG allowlist entry, at schema 1.9, with payments on. */
export function payPolicy(rule: Partial<X402Payments> | null = {}, over: (p: Policy) => void = () => {}): Policy {
  const p = spendPolicy(null);
  p.schema_version = "1.9";
  p.contracts.allowlist = p.contracts.allowlist.filter((e) => e.address.toLowerCase() !== USDG);
  if (rule !== null) p.x402_payments = JSON.parse(JSON.stringify({ ...PAY_RULE, ...rule }));
  over(p);
  return p;
}

/** A $0.01 payment in USDG: $0.01 to the merchant, $0.002 fee, valid for two minutes. */
export function payment(over: Partial<X402Payment> = {}): X402Payment {
  return {
    rail: "tender",
    permit2: PERMIT2_ADDRESS,
    spender: TENDER_SETTLEMENT,
    token: USDG,
    amount: "12000",
    nonce: "71234567890123456789",
    deadline: NOW + 120,
    merchant: MERCHANT,
    amount_out: "10000",
    fee: "2000",
    resource: `0x${"ab".repeat(32)}`,
    pay_with: USDG,
    ...over,
  };
}

/** The payment as the server hands it to the engines: `to` is the spender, no value, no calldata. */
export function payIntent(over: Partial<X402Payment> = {}, id = "pay-1", deadline?: number): Intent {
  const p = payment(over);
  return { request_id: id, agent_id: "agent-a", chain_id: 4663, from: ACCOUNT, to: p.spender as Intent["to"], value_wei: "0", data: "0x", deadline: deadline ?? p.deadline, x402_payment: p };
}

/** approve(Permit2, amount) on `token`. */
export function approveIntent(amount: bigint, token: string = USDG, spender: string = PERMIT2_ADDRESS): Intent {
  return { request_id: "appr-1", agent_id: "agent-a", chain_id: 4663, from: ACCOUNT, to: token as Intent["to"], value_wei: "0", data: `${APPROVE}${word(spender)}${word(amount)}` as Intent["data"], deadline: NOW + 120 };
}

/** The simulation of that approval: the allowance it leaves open to Permit2, and nothing leaving the account. */
const approveSim = (amount: bigint, token: string = USDG): AssetSimulation =>
  sim({ approvals: [{ token: token as Intent["to"], spender: PERMIT2_ADDRESS, amount: amount.toString() }], allowances_after: [{ token: token as Intent["to"], spender: PERMIT2_ADDRESS, amount: amount.toString() }] });

export const payEnv = (over: Partial<Environment> = {}): Environment => ({ ...spendEnv(null), ...over });

export interface PayCase { name: string; policy: Policy; intent: Intent; env: Environment; state?: LedgerState; decision: string; code: string | null }

const malformed = (over: Partial<X402Payment> & Record<string, unknown>): Intent => ({ ...payIntent(), x402_payment: { ...payment(), ...over } as X402Payment });

export const X402_CASES: PayCase[] = [
  { name: "a payment within every rule is allowed", policy: payPolicy(), intent: payIntent(), env: payEnv(), decision: "ALLOW", code: null },
  { name: "with no merchant list any merchant may be paid", policy: payPolicy({ merchants: [] }), intent: payIntent({ merchant: OTHER }), env: payEnv(), decision: "ALLOW", code: null },
  { name: "a policy without the payments section refuses payments", policy: payPolicy(null), intent: payIntent(), env: payEnv(), decision: "DENY", code: "PS_PAY_001" },
  { name: "payments switched off are refused", policy: payPolicy({ enabled: false }), intent: payIntent(), env: payEnv(), decision: "DENY", code: "PS_PAY_001" },
  { name: "a spender other than Tender's settlement contract is refused", policy: payPolicy(), intent: { ...payIntent({ spender: OTHER }), to: OTHER }, env: payEnv(), decision: "DENY", code: "PS_PAY_002" },
  { name: "a signature for a contract other than Permit2 is refused", policy: payPolicy(), intent: payIntent({ permit2: OTHER }), env: payEnv(), decision: "DENY", code: "PS_PAY_002" },
  { name: "a token the policy does not pay with is refused", policy: payPolicy(), intent: payIntent({ token: STOCK, pay_with: STOCK }), env: payEnv(), decision: "DENY", code: "PS_PAY_003" },
  { name: "a permit for another token than the one paid with is refused", policy: payPolicy({ tokens: [USDG, STOCK] }), intent: payIntent({ token: STOCK }), env: payEnv(), decision: "DENY", code: "PS_PAY_003" },
  { name: "a merchant not on the list is refused", policy: payPolicy(), intent: payIntent({ merchant: OTHER }), env: payEnv(), decision: "DENY", code: "PS_PAY_004" },
  { name: "a merchant on the denylist is refused", policy: payPolicy({ merchants: [] }, (p) => p.contracts.denylist.push(OTHER as Intent["to"])), intent: payIntent({ merchant: OTHER }), env: payEnv(), decision: "DENY", code: "PS_POLICY_002" },
  { name: "a merchant on an imported deny list is refused", policy: payPolicy(), intent: payIntent(), env: payEnv({ deny_feed: [MERCHANT] }), decision: "DENY", code: "PS_POLICY_003" },
  { name: "a fee above the maximum is refused", policy: payPolicy(), intent: payIntent({ fee: "100001", amount: "110001" }), env: payEnv(), decision: "DENY", code: "PS_PAY_005" },
  { name: "a signature valid for too long is refused", policy: payPolicy(), intent: payIntent({ deadline: NOW + 301 }), env: payEnv(), decision: "DENY", code: "PS_PAY_006" },
  { name: "an expired payment signature is refused", policy: payPolicy(), intent: payIntent({ deadline: NOW }, "pay-1", NOW + 60), env: payEnv(), decision: "DENY", code: "PS_PAY_006" },
  { name: "a payment with no price for its token is refused", policy: payPolicy(), intent: payIntent(), env: payEnv({ spend_prices: null }), decision: "DENY", code: "PS_PRICE_001" },
  { name: "a payment with a stale price is refused", policy: payPolicy(), intent: payIntent(), env: payEnv({ spend_prices: prices({ observed_at: NOW - 61 }) }), decision: "DENY", code: "PS_PRICE_001" },
  { name: "a payment whose token price is unavailable is refused", policy: payPolicy(), intent: payIntent(), env: payEnv({ spend_prices: prices({ unavailable: [USDG] }) }), decision: "DENY", code: "PS_PRICE_001" },
  { name: "a payment above the per-payment maximum is refused", policy: payPolicy(), intent: payIntent({ amount: "5000001", amount_out: "4990000" }), env: payEnv(), decision: "DENY", code: "PS_PAY_007" },
  { name: "a payment at the review line is held for a person", policy: payPolicy(), intent: payIntent({ amount: "2000000", amount_out: "1990000" }), env: payEnv(), decision: "REQUIRES_HUMAN_SIGNATURE", code: "PS_HUMAN_001" },
  { name: "a payment counts against the hourly budget", policy: payPolicy({ max_payment_usd_micros: usd(100000), review_above_usd_micros: usd(100000) }, (p) => (p.human_approval.usd_threshold_micros = usd(100000))), intent: payIntent({ amount: "11000000", amount_out: "10990000" }), env: payEnv(), state: USED_90, decision: "DENY", code: "PS_BUDGET_001" },
  { name: "a payment counts against the token spend cap", policy: payPolicy({}, (p) => (p.token_spend = { enabled: true, max_transaction_usd_micros: "10000", on_price_unavailable: "deny", max_closed_market_price_age_seconds: 259200, require_output_to_account: true })), intent: payIntent(), env: payEnv(), decision: "DENY", code: "PS_BUDGET_001" },
  { name: "the policy's human approval threshold applies to payments", policy: payPolicy({}, (p) => (p.human_approval.usd_threshold_micros = "10000")), intent: payIntent(), env: payEnv(), decision: "REQUIRES_HUMAN_SIGNATURE", code: "PS_HUMAN_001" },
  { name: "an account stop on the registry refuses payments", policy: payPolicy(), intent: payIntent(), env: payEnv({ registry_stop: { held_by_account: true, observed_at: NOW - 2 } }), decision: "DENY", code: "PS_PAUSED_001" },
  { name: "paying with the project token is refused by the treasury guard", policy: payPolicy({ tokens: [USDG, PROJECT] }, (p) => (p.treasury_guard = JSON.parse(JSON.stringify(GUARD)))), intent: payIntent({ token: PROJECT, pay_with: PROJECT }), env: payEnv({ spend_prices: prices({ prices: [...prices().prices, { token: PROJECT, price_micros: "1000", decimals: 18 }] }), treasury: null }), decision: "DENY", code: "PS_TREASURY_001" },
  { name: "a USDG payment passes a treasury guard on the project token", policy: payPolicy({}, (p) => (p.treasury_guard = JSON.parse(JSON.stringify(GUARD)))), intent: payIntent(), env: payEnv({ treasury: null }), decision: "ALLOW", code: null },
  { name: "a payment passes asset safety and token safety without a simulation", policy: payPolicy({}, (p) => {
      p.asset_safety = { enabled: true, max_transfer_tax_bps: 500, max_slippage_bps: 100, require_sell_simulation: true, block_unlimited_approvals: true, on_simulation_unavailable: "deny", max_simulation_age_seconds: 30 };
      p.token_safety = { enabled: true, source: "qproof", on_incomplete: "deny", on_watch: "deny", watch_review_above_usd_micros: "0", max_report_age_seconds: 3600, fetch: "cached", exempt_tokens: [] };
    }), intent: payIntent(), env: payEnv(), decision: "ALLOW", code: null },
  { name: "a resource that is not 32 bytes is malformed", policy: payPolicy(), intent: malformed({ resource: "0xabcd" }), env: payEnv(), decision: "DENY", code: "PS_REQUEST_001" },
  { name: "a payment carrying value is malformed", policy: payPolicy(), intent: { ...payIntent(), value_wei: "1" }, env: payEnv(), decision: "DENY", code: "PS_REQUEST_001" },
  { name: "a payment whose target is not its spender is malformed", policy: payPolicy(), intent: { ...payIntent(), to: RECIPIENT as Intent["to"] }, env: payEnv(), decision: "DENY", code: "PS_REQUEST_001" },
  { name: "a payment with a non-integer amount is malformed", policy: payPolicy(), intent: malformed({ amount: "1.5" }), env: payEnv(), decision: "DENY", code: "PS_REQUEST_001" },
  // The Permit2 approval payments need.
  { name: "a capped Permit2 approval of a payment token is allowed", policy: payPolicy(), intent: approveIntent(50_000_000n), env: spendEnv(approveSim(50_000_000n)), decision: "ALLOW", code: null },
  { name: "the Permit2 approval does not count against the spend limits", policy: payPolicy({}, (p) => (p.token_spend = { enabled: true, max_transaction_usd_micros: "1000000", on_price_unavailable: "deny", max_closed_market_price_age_seconds: 259200, require_output_to_account: true })), intent: approveIntent(300_000_000n), env: spendEnv(approveSim(300_000_000n)), decision: "ALLOW", code: null },
  { name: "the Permit2 approval passes the unlimited-approval block of asset safety", policy: payPolicy({}, (p) => (p.asset_safety = { enabled: true, max_transfer_tax_bps: 500, max_slippage_bps: 100, require_sell_simulation: true, block_unlimited_approvals: true, on_simulation_unavailable: "deny", max_simulation_age_seconds: 30 })), intent: approveIntent(50_000_000n), env: spendEnv(approveSim(50_000_000n)), decision: "ALLOW", code: null },
  { name: "a Permit2 approval above the cap is refused", policy: payPolicy(), intent: approveIntent(300_000_001n), env: spendEnv(approveSim(300_000_001n)), decision: "DENY", code: "PS_PAY_008" },
  { name: "an unlimited Permit2 approval is refused", policy: payPolicy(), intent: approveIntent(2n ** 256n - 1n), env: spendEnv(approveSim(2n ** 256n - 1n)), decision: "DENY", code: "PS_PAY_008" },
  { name: "a Permit2 approval with no price is refused", policy: payPolicy(), intent: approveIntent(50_000_000n), env: { ...spendEnv(approveSim(50_000_000n)), spend_prices: null }, decision: "DENY", code: "PS_PRICE_001" },
  { name: "approving a token the policy does not pay with to Permit2 is refused", policy: payPolicy(), intent: approveIntent(1n, STOCK), env: spendEnv(approveSim(1n, STOCK)), decision: "DENY", code: "PS_PAY_003" },
  { name: "without payments the Permit2 approval needs an allowlist entry", policy: payPolicy({ enabled: false }), intent: approveIntent(50_000_000n), env: spendEnv(approveSim(50_000_000n)), decision: "DENY", code: "PS_TARGET_001" },
  { name: "with payments on, any call to Permit2 is refused", policy: payPolicy({}, (p) => p.contracts.allowlist.push({ address: PERMIT2_ADDRESS, selectors: ["0x87517c45"], require_verified_code: false })), intent: { ...approveIntent(1n), to: PERMIT2_ADDRESS, data: `0x87517c45${"00".repeat(128)}` as Intent["data"] }, env: spendEnv(sim()), decision: "DENY", code: "PS_PAY_002" },
];

export const X402_STATE = EMPTY_STATE;
