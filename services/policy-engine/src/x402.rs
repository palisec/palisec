//! x402 payments (schema 1.9). Mirrors the x402 section of packages/policy-schema/src/simulator.ts: same order,
//! codes and wording. A payment is a Permit2 witness transfer the account signs, decoded by the server; the
//! token's price is an input read before evaluation. Malformed input is an engine error (the dual evaluator then
//! fails closed), raised at the same points the reference throws.

use crate::asset::Asset::{self, *};
use crate::asset::{amount_of, bad, int_of, list_of, record_of, str_of};
use crate::js::{big, fingerprint, format_usd, int, is_address, is_uint, lower};
use crate::loss::token_usd;
use crate::spend::SPEND_INPUT_MAX_AGE;
use num_bigint::BigUint;
use serde_json::Value;

type Res<T> = Result<T, String>;

pub const TENDER_SETTLEMENT: &str = "0x7a93fe8c092b1929d6ffe5085b3619b9071b97c4";
pub const PERMIT2: &str = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const APPROVE_SELECTOR: &str = "0x095ea7b3";

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Payment,
    Permit2Approval,
}

fn sget<'a>(o: &'a Value, k: &str) -> &'a str {
    o.get(k).and_then(Value::as_str).unwrap_or("")
}

/// The loop-check fingerprints. A payment is keyed by its Permit2 nonce and by what it pays for.
pub fn loop_keys(intent: &Value, agent_id: &str, to_lower: &str, data: &str, selector: Option<&str>, value_wei: &str) -> (String, String) {
    if let Some(p) = intent.get("x402_payment") {
        return (
            fingerprint(&format!("x402|{}", sget(p, "nonce"))),
            fingerprint(&format!("{agent_id}|x402|{}|{}|{}", lower(sget(p, "merchant")), lower(sget(p, "resource")), sget(p, "amount_out"))),
        );
    }
    (fingerprint(&format!("{}|{}", to_lower, lower(data))), fingerprint(&format!("{}|{}|{}|{}", agent_id, to_lower, selector.unwrap_or("native"), value_wei)))
}

fn is_bytes32(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 66 && b.starts_with(b"0x") && b[2..].iter().all(u8::is_ascii_hexdigit)
}

/// The first malformed field of a payment request, or None.
pub fn schema_bad(intent: &Value) -> Option<String> {
    let Some(Value::Object(o)) = intent.get("x402_payment") else {
        return Some("x402_payment".into());
    };
    let string = |k: &str| o.get(k).and_then(Value::as_str);
    let addr = |k: &str| !string(k).is_some_and(is_address);
    let uint = |k: &str| !string(k).is_some_and(is_uint);
    if string("rail") != Some("tender") {
        return Some("x402_payment.rail".into());
    }
    for k in ["permit2", "spender", "token"] {
        if addr(k) {
            return Some(format!("x402_payment.{k}"));
        }
    }
    for k in ["amount", "nonce"] {
        if uint(k) {
            return Some(format!("x402_payment.{k}"));
        }
    }
    if o.get("deadline").and_then(int).is_none() {
        return Some("x402_payment.deadline".into());
    }
    if addr("merchant") {
        return Some("x402_payment.merchant".into());
    }
    for k in ["amount_out", "fee"] {
        if uint(k) {
            return Some(format!("x402_payment.{k}"));
        }
    }
    if !string("resource").is_some_and(is_bytes32) {
        return Some("x402_payment.resource".into());
    }
    if addr("pay_with") {
        return Some("x402_payment.pay_with".into());
    }
    if sget(intent, "value_wei") != "0" || sget(intent, "data") != "0x" {
        return Some("x402_payment (a payment carries no value or calldata)".into());
    }
    if lower(sget(intent, "to")) != lower(string("spender").unwrap_or("")) {
        return Some("to (must be the payment's spender)".into());
    }
    None
}

/// A token's checked price from the spend prices read before evaluation; None when there is none, it is stale or unavailable.
fn price_of(env: &Value, now: i64, token: &str) -> Res<Option<(BigUint, u32)>> {
    let sp = match env.get("spend_prices") {
        None | Some(Value::Null) => return Ok(None),
        v => record_of(v, "spend_prices")?,
    };
    let age = now - int_of(sp.get("observed_at"), "spend_prices.observed_at")?;
    let mut prices: Vec<(String, BigUint, u32)> = Vec::new();
    for x in list_of(sp.get("prices"), "spend_prices.prices")? {
        let o = record_of(Some(x), "spend_prices.prices")?;
        let t = lower(str_of(o.get("token"), "prices.token")?);
        let price = amount_of(o.get("price_micros"), "prices.price_micros")?;
        let decimals = int_of(o.get("decimals"), "prices.decimals")?;
        if !(0..=36).contains(&decimals) {
            return bad("prices.decimals must be between 0 and 36");
        }
        if !prices.iter().any(|(k, _, _)| *k == t) {
            prices.push((t, price, decimals as u32));
        }
    }
    let mut missing: Vec<String> = Vec::new();
    for t in list_of(sp.get("unavailable"), "spend_prices.unavailable")? {
        missing.push(lower(str_of(Some(t), "unavailable")?));
    }
    if age > SPEND_INPUT_MAX_AGE || missing.iter().any(|m| m == token) {
        return Ok(None);
    }
    Ok(prices.into_iter().find(|(k, _, _)| k == token).map(|(_, p, d)| (p, d)))
}

fn addresses(rules: &Value, k: &str) -> Vec<String> {
    rules.get(k).and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(lower).collect()).unwrap_or_default()
}

/// The payment check: the outcome, the mode it puts the evaluation in, and the payment's USD amount.
pub fn check(policy: &Value, intent: &Value, env: &Value, now: i64, selector: Option<&str>, data: &str) -> Res<(Asset, Option<Mode>, BigUint)> {
    let zero = BigUint::default();
    let rules = policy.get("x402_payments").filter(|r| r.is_object());
    let on = rules.and_then(|r| r.get("enabled")) == Some(&Value::Bool(true));
    let to = lower(sget(intent, "to"));
    let Some(pay) = intent.get("x402_payment") else {
        if !on {
            return Ok((Pass("Not an x402 payment.".into()), None, zero));
        }
        let r = rules.unwrap();
        if to == PERMIT2 {
            return Ok((Fail("PS_PAY_002", "With x402 payments on, a call to Permit2 is refused: payments are signed witness transfers to the settlement contract, each co-signed.".into()), None, zero));
        }
        if selector != Some(APPROVE_SELECTOR) || crate::evaluate::address_arg(data, 0).as_deref() != Some(PERMIT2) {
            return Ok((Pass("Not an x402 payment.".into()), None, zero));
        }
        if !addresses(r, "tokens").contains(&to) {
            return Ok((Fail("PS_PAY_003", format!("{to} is not a token this policy pays with, so it may not be approved to Permit2.")), None, zero));
        }
        let d = data.to_ascii_lowercase();
        let word = d.get(74..138).filter(|w| w.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)));
        let Some(word) = word else {
            return Ok((Fail("PS_PAY_008", "The approval amount cannot be read.".into()), None, zero));
        };
        let amount = BigUint::parse_bytes(word.as_bytes(), 16).unwrap_or_default();
        if amount >= BigUint::from(1u32) << 128u32 {
            return Ok((Fail("PS_PAY_008", format!("An unlimited approval of {to} to Permit2 is refused.")), None, zero));
        }
        let Some((price, decimals)) = price_of(env, now, &to)? else {
            return Ok((Fail("PS_PRICE_001", format!("No reliable price for {to}, so the Permit2 approval cannot be checked against the cap.")), None, zero));
        };
        let usd = token_usd(&amount, &price, decimals, true);
        let cap = big(sget(r, "max_allowance_usd_micros"));
        if usd > cap {
            return Ok((Fail("PS_PAY_008", format!("Approves {} of {to} to Permit2, above the {} cap for x402 payments.", format_usd(&usd), format_usd(&cap))), None, zero));
        }
        return Ok((
            Pass(format!("Approves {amount} of {to} ({}) to Permit2 for x402 payments, within the {} cap; each payment is still co-signed on its own.", format_usd(&usd), format_usd(&cap))),
            Some(Mode::Permit2Approval),
            zero,
        ));
    };
    if !on {
        return Ok((Fail("PS_PAY_001", "x402 payments are not turned on for this policy.".into()), None, zero));
    }
    let r = rules.unwrap();
    let spender = lower(sget(pay, "spender"));
    let permit2 = lower(sget(pay, "permit2"));
    if permit2 != PERMIT2 || spender != TENDER_SETTLEMENT {
        return Ok((
            Fail(
                "PS_PAY_002",
                format!("The signature is for spender {spender} through {permit2}; a payment must go to Tender's settlement contract {TENDER_SETTLEMENT} through Permit2 {PERMIT2}."),
            ),
            None,
            zero,
        ));
    }
    let token = lower(sget(pay, "token"));
    let pay_with = lower(sget(pay, "pay_with"));
    if token != pay_with {
        return Ok((Fail("PS_PAY_003", format!("The permit is for {token}, not {pay_with}, the token the agent pays with.")), None, zero));
    }
    if !addresses(r, "tokens").contains(&token) {
        return Ok((Fail("PS_PAY_003", format!("{token} is not a token this policy pays with.")), None, zero));
    }
    let merchant = lower(sget(pay, "merchant"));
    let deny: Vec<String> = policy["contracts"]["denylist"].as_array().ok_or("denylist must be an array")?.iter().filter_map(Value::as_str).map(lower).collect();
    if deny.contains(&merchant) {
        return Ok((Fail("PS_POLICY_002", format!("Merchant {merchant} is on the explicit denylist.")), None, zero));
    }
    if let Some(Value::Array(feed)) = env.get("deny_feed") {
        if feed.iter().filter_map(Value::as_str).any(|a| lower(a) == merchant) {
            return Ok((Fail("PS_POLICY_003", format!("Merchant {merchant} is on an imported deny list.")), None, zero));
        }
    }
    let merchants = addresses(r, "merchants");
    if !merchants.is_empty() && !merchants.contains(&merchant) {
        return Ok((Fail("PS_PAY_004", format!("{merchant} is not on the policy's merchant list.")), None, zero));
    }
    let fee = big(sget(pay, "fee"));
    let max_fee = big(sget(r, "max_fee_usd_micros"));
    if fee > max_fee {
        return Ok((Fail("PS_PAY_005", format!("Fee {} is above the {} maximum.", format_usd(&fee), format_usd(&max_fee))), None, zero));
    }
    let deadline = pay.get("deadline").and_then(int).ok_or("x402_payment.deadline must be an integer")?;
    let left = deadline - now;
    if left <= 0 {
        return Ok((Fail("PS_PAY_006", format!("The payment signature expired at {deadline} (now {now}).")), None, zero));
    }
    let max_deadline = r.get("max_deadline_seconds").and_then(int).ok_or("x402_payments.max_deadline_seconds must be an integer")?;
    if left > max_deadline {
        return Ok((Fail("PS_PAY_006", format!("The payment signature would stay valid for {left}s; the policy allows at most {max_deadline}s.")), None, zero));
    }
    let Some((price, decimals)) = price_of(env, now, &token)? else {
        return Ok((Fail("PS_PRICE_001", format!("No reliable price for {token}, so the payment cannot be counted against the limits.")), None, zero));
    };
    let amount = sget(pay, "amount");
    let usd = token_usd(&big(amount), &price, decimals, true);
    let max = big(sget(r, "max_payment_usd_micros"));
    if usd > max {
        return Ok((Fail("PS_PAY_007", format!("{} is above the {} per-payment maximum.", format_usd(&usd), format_usd(&max))), None, zero));
    }
    let line = big(sget(r, "review_above_usd_micros"));
    let what = format!(
        "Pays {merchant} {} USDG units for resource {} with at most {amount} of {token} ({usd} USD micros), fee {} USDG units, {left}s to the deadline.",
        sget(pay, "amount_out"),
        lower(sget(pay, "resource")),
        sget(pay, "fee")
    );
    if usd >= line {
        let detail = format!("{what} {} meets the {} line at which a payment is held for a person.", format_usd(&usd), format_usd(&line));
        return Ok((Review("PS_HUMAN_001", detail), Some(Mode::Payment), usd));
    }
    Ok((Pass(what), Some(Mode::Payment), usd))
}

/// A payment's USD amount against the token spend rule's per-transaction cap (the hourly budget counts it too).
pub fn spend(policy: &Value, usd: &BigUint) -> Asset {
    let rules = match policy.get("token_spend") {
        Some(r @ Value::Object(_)) if r.get("enabled") == Some(&Value::Bool(true)) => r,
        _ => return Pass("The payment is counted in USD by the payment check.".into()),
    };
    let cap = big(sget(rules, "max_transaction_usd_micros"));
    if *usd > cap {
        return Fail("PS_BUDGET_001", format!("Payment {} exceeds the per-transaction limit of {}.", format_usd(usd), format_usd(&cap)));
    }
    Pass(format!("Payment {} \u{2264} {}.", format_usd(usd), format_usd(&cap)))
}

/// A payment never sends the project token: it would leave for the settlement contract, which is no allowed destination.
pub fn treasury(policy: &Value, intent: &Value) -> Asset {
    let g = match policy.get("treasury_guard") {
        Some(g @ Value::Object(_)) if g.get("enabled") == Some(&Value::Bool(true)) => g,
        _ => return Pass("No treasury guard on this policy.".into()),
    };
    let pay = &intent["x402_payment"];
    if lower(sget(pay, "token")) == lower(sget(g, "project_token")) {
        return Fail(
            "PS_TREASURY_001",
            format!("The payment would send the project token to {}, which is not an allowed destination or sell venue.", lower(sget(pay, "spender"))),
        );
    }
    Pass("The payment does not move the project token.".into())
}

/// The token and amount a payment can take from the account, for the loss limit.
pub fn outflow(intent: &Value) -> Option<(String, BigUint)> {
    let p = intent.get("x402_payment")?;
    Some((lower(sget(p, "token")), big(sget(p, "amount"))))
}
