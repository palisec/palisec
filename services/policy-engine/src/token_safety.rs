//! Token safety (schema 1.8). Mirrors `tokenSafetyCheck` in packages/policy-schema/src/simulator.ts: same
//! order, codes and wording. The QProof reports and the simulation are inputs read before evaluation;
//! malformed input is an engine error (the dual evaluator then fails closed), raised where the reference throws.

use crate::asset::Asset::{self, *};
use crate::asset::{amounts, bad, bool_of, int_of, list_of, record_of, str_of, NATIVE_TOKEN};
use crate::js::{big, format_usd, lower};
use num_bigint::BigUint;
use serde_json::Value;

type Res<T> = Result<T, String>;

const TOKEN_APPROVALS: [&str; 3] = ["0x095ea7b3", "0x39509351", "0xd505accf"];
const PERMIT2: &str = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const PERMIT2_APPROVE: &str = "0x87517c45";
const TOKEN_LEVELS: [&str; 5] = ["clear", "watch", "danger", "incomplete", "info"];

struct Report {
    token: String,
    held: bool,
    level: Option<String>,
    sellable: Option<bool>,
    required_missing: i64,
    stale: bool,
    checked_at: Option<i64>,
    block: Option<i64>,
    report_url: Option<String>,
}

fn opt_int(v: Option<&Value>, what: &str) -> Res<Option<i64>> {
    match v {
        Some(Value::Null) => Ok(None),
        _ => int_of(v, what).map(Some),
    }
}

fn reports(env: &Value) -> Res<Option<Vec<Report>>> {
    let raw = match env.get("token_safety") {
        None | Some(Value::Null) => return Ok(None),
        Some(v) => v,
    };
    let o = record_of(Some(raw), "token_safety")?;
    int_of(o.get("observed_at"), "token_safety.observed_at")?;
    let mut out: Vec<Report> = Vec::new();
    for x in list_of(o.get("reports"), "token_safety.reports")? {
        let r = record_of(Some(x), "token_safety.reports")?;
        let token = lower(str_of(r.get("token"), "token_safety.reports.token")?);
        let level = match r.get("level") {
            Some(Value::Null) => None,
            v => Some(str_of(v, "token_safety.reports.level")?.to_owned()),
        };
        if let Some(l) = &level {
            if !TOKEN_LEVELS.contains(&l.as_str()) {
                return bad("token_safety.reports.level is not a QProof level");
            }
        }
        let report_url = match r.get("report_url") {
            Some(Value::Null) => None,
            v => Some(str_of(v, "token_safety.reports.report_url")?.to_owned()),
        };
        for f in list_of(r.get("flags"), "token_safety.reports.flags")? {
            str_of(Some(f), "token_safety.reports.flags")?;
        }
        let report = Report {
            held: bool_of(r.get("held"), "token_safety.reports.held")?,
            level,
            sellable: match r.get("sellable") {
                Some(Value::Null) => None,
                v => Some(bool_of(v, "token_safety.reports.sellable")?),
            },
            required_missing: int_of(r.get("required_missing"), "token_safety.reports.required_missing")?,
            stale: bool_of(r.get("stale"), "token_safety.reports.stale")?,
            checked_at: opt_int(r.get("checked_at"), "token_safety.reports.checked_at")?,
            block: opt_int(r.get("block"), "token_safety.reports.block")?,
            report_url,
            token,
        };
        if !out.iter().any(|e| e.token == report.token) {
            out.push(report);
        }
    }
    Ok(Some(out))
}

pub fn check(policy: &Value, intent: &Value, env: &Value, now: i64, selector: Option<&str>, usd: &BigUint) -> Res<Asset> {
    let rules = match policy.get("token_safety") {
        Some(Value::Object(r)) if r.get("enabled") == Some(&Value::Bool(true)) => r,
        _ => return Ok(Pass("Token safety is off for this policy.".into())),
    };
    let exempt: Vec<String> = rules.get("exempt_tokens").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(lower).collect()).unwrap_or_default();
    // (token, acquire) in first-seen order, like a JavaScript Map.
    let mut tokens: Vec<(String, bool)> = Vec::new();
    let mut add = |t: &str, acquire: bool| {
        let k = lower(t);
        if k == NATIVE_TOKEN || exempt.contains(&k) {
            return;
        }
        match tokens.iter_mut().find(|(x, _)| *x == k) {
            Some((_, a)) => *a = *a || acquire,
            None => tokens.push((k, acquire)),
        }
    };
    let to = lower(intent.get("to").and_then(Value::as_str).unwrap_or(""));
    if let Some(sel) = selector {
        if TOKEN_APPROVALS.contains(&sel) {
            add(&to, false);
        }
        if sel == PERMIT2_APPROVE && to == PERMIT2 {
            let d = intent.get("data").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
            let w = d.get(10..d.len().min(74)).unwrap_or("");
            if w.len() == 64 && w.starts_with("000000000000000000000000") && w[24..].bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) {
                add(&format!("0x{}", &w[24..]), false);
            }
        }
    }
    let simulated = !matches!(env.get("asset_simulation"), None | Some(Value::Null));
    if simulated {
        let sim = record_of(env.get("asset_simulation"), "asset_simulation")?;
        for x in list_of(sim.get("approvals"), "approvals")? {
            let t = str_of(record_of(Some(x), "approvals")?.get("token"), "approvals.token")?;
            add(t, false);
        }
        for (t, _) in amounts(sim.get("inflows"), "inflows")? {
            add(&t, true);
        }
    }
    if let Some(declared) = intent.get("asset_intent") {
        let d = record_of(Some(declared), "asset_intent")?;
        for (t, _) in amounts(d.get("receive"), "asset_intent.receive")? {
            add(&t, true);
        }
    }

    let review_incomplete = rules.get("on_incomplete").and_then(Value::as_str) == Some("review");
    let incomplete = |why: String| -> Asset {
        if review_incomplete {
            Review("PS_TOKEN_002", format!("{why} A missing, partial or old report is never clear; the policy holds this for a person."))
        } else {
            Fail("PS_TOKEN_002", format!("{why} A missing, partial or old report is never clear, so the request fails closed."))
        }
    };
    // No shortcut for calls without a selector: sending ETH can run a receive or fallback function that hands over a token.
    if !simulated {
        return Ok(incomplete("No simulation of this call, so the tokens it acquires are unknown.".into()));
    }
    if tokens.is_empty() {
        return Ok(Pass("The operation acquires or approves no token that needs a safety report.".into()));
    }

    let reports = reports(env)?;
    let max_age = rules.get("max_report_age_seconds").and_then(crate::js::int).unwrap_or(0);
    let on_watch = rules.get("on_watch").and_then(Value::as_str).unwrap_or("");
    let line = big(rules.get("watch_review_above_usd_micros").and_then(Value::as_str).unwrap_or("0"));
    let mut review: Option<Asset> = None;
    let mut seen: Vec<String> = Vec::new();
    for (token, acquire) in &tokens {
        let r = reports.as_ref().and_then(|l| l.iter().find(|e| &e.token == token));
        if !acquire && r.map(|e| e.held) == Some(true) {
            seen.push(format!("{token} held (approval to exit)"));
            continue;
        }
        let r = match r {
            Some(e) if e.level.is_some() => e,
            _ => return Ok(incomplete(format!("No QProof report for {token}."))),
        };
        let level = r.level.as_deref().unwrap_or("");
        let at = r.checked_at.map(|v| v.to_string()).unwrap_or_else(|| "an unknown time".into());
        let block = r.block.map(|v| v.to_string()).unwrap_or_else(|| "unknown".into());
        let url = r.report_url.as_ref().filter(|u| !u.is_empty()).map(|u| format!(", report {u}")).unwrap_or_default();
        let place = format!("QProof checked {token} at {at} (block {block}){url}.");
        if level == "danger" {
            return Ok(Fail("PS_TOKEN_001", format!("{token} is rated danger. {place}")));
        }
        if r.sellable == Some(false) {
            return Ok(Fail("PS_TOKEN_001", format!("{token} cannot be sold in QProof's sell simulation. {place}")));
        }
        if r.stale {
            return Ok(incomplete(format!("The QProof report for {token} is stale. {place}")));
        }
        let Some(checked_at) = r.checked_at else {
            return Ok(incomplete(format!("The QProof report for {token} has no check time.")));
        };
        let age = now - checked_at;
        if age > max_age {
            return Ok(incomplete(format!("The QProof report for {token} is {age}s old; maximum is {max_age}s. {place}")));
        }
        if level == "incomplete" && r.required_missing > 0 {
            return Ok(incomplete(format!("The QProof report for {token} is missing {} required check(s). {place}", r.required_missing)));
        }
        if level == "watch" || level == "incomplete" {
            if on_watch == "deny" {
                return Ok(Fail("PS_TOKEN_003", format!("{token} is on watch and the policy denies watched tokens. {place}")));
            }
            if on_watch == "review" && usd >= &line && review.is_none() {
                review = Some(Review("PS_TOKEN_003", format!("{token} is on watch and {} meets the {} line for a person to sign. {place}", format_usd(usd), format_usd(&line))));
            }
            seen.push(format!("{token} watch"));
            continue;
        }
        seen.push(format!("{token} {level}"));
    }
    Ok(review.unwrap_or_else(|| Pass(format!("QProof reports: {}.", seen.join(", ")))))
}
