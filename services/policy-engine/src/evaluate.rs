//! The evaluator. Mirrors `evaluate` in packages/policy-schema/src/simulator.ts check for check:
//! same order, same reason codes, same wording, same next-state snapshot. Shared fixtures and a
//! seeded fuzz suite prove the two agree; the API runs both and fails closed if they ever differ.

use crate::js::{big, big_strict, fingerprint, format_usd, int, is_address, is_hex, is_uint, lower, selector_of, wei_to_usd_micros};
use crate::validate::validate;
use num_bigint::BigUint;
use serde_json::{json, Map, Value};

const WINDOW_SECONDS: i64 = 3600;
const RESERVATION_TTL_SECONDS: i64 = 300;
const MAX_CALLDATA_BYTES: usize = 65536;

pub fn retryable(code: &str) -> bool {
    matches!(code, "PS_BUDGET_001" | "PS_RATE_001" | "PS_ATTEST_001" | "PS_FEE_001" | "PS_PAUSED_001" | "PS_STATE_001" | "PS_CHAIN_001" | "PS_RECOVERY_003" | "PS_LOSS_003" | "PS_PRICE_001" | "PS_SIM_002" | "PS_TREASURY_002" | "PS_TOKEN_002")
}

const LIVE_CHECKS: [(&str, &str); 5] = [
    ("simulate", "Execution simulation against chain state"),
    ("bind", "Authorization bound to operation hash, chain, policy version, expiry"),
    ("sign", "Signature from the protected signing path"),
    ("validate_onchain", "Smart-account validation of the Palisec signature"),
    ("submit", "Bundler submission and receipt reconciliation"),
];

type Res<T> = Result<T, String>;

fn field<'a>(o: &'a Value, k: &str) -> Res<&'a Value> {
    o.get(k).ok_or_else(|| format!("missing field {k}"))
}
fn s<'a>(o: &'a Value, k: &str) -> Res<&'a str> {
    field(o, k)?.as_str().ok_or_else(|| format!("{k} must be a string"))
}
fn n(o: &Value, k: &str) -> Res<i64> {
    int(field(o, k)?).ok_or_else(|| format!("{k} must be an integer"))
}
fn b(o: &Value, k: &str) -> Res<bool> {
    field(o, k)?.as_bool().ok_or_else(|| format!("{k} must be a boolean"))
}
fn arr<'a>(o: &'a Value, k: &str) -> Res<&'a Vec<Value>> {
    field(o, k)?.as_array().ok_or_else(|| format!("{k} must be an array"))
}
fn obj<'a>(o: &'a Value, k: &str) -> Res<&'a Map<String, Value>> {
    field(o, k)?.as_object().ok_or_else(|| format!("{k} must be an object"))
}
fn strings(o: &Value, k: &str) -> Res<Vec<String>> {
    arr(o, k)?.iter().map(|v| v.as_str().map(str::to_owned).ok_or_else(|| format!("{k} must hold strings"))).collect()
}

/// `policy?.contracts.allowlist.find((e) => e.address.toLowerCase() === to)`, including the cases
/// where JavaScript would throw (reported as an engine error).
fn find_entry<'a>(policy: &'a Value, to_lower: &str) -> Res<Option<&'a Map<String, Value>>> {
    if policy.is_null() {
        return Ok(None);
    }
    let contracts = match policy {
        Value::Object(m) => m.get("contracts"),
        _ => None,
    };
    let list = match contracts {
        Some(Value::Object(c)) => match c.get("allowlist") {
            Some(Value::Array(a)) => a,
            _ => return Err("policy.contracts.allowlist is not an array".into()),
        },
        _ => return Err("policy.contracts is not an object".into()),
    };
    for e in list {
        match e {
            Value::Object(m) => match m.get("address") {
                Some(Value::String(a)) => {
                    if lower(a) == to_lower {
                        return Ok(Some(m));
                    }
                }
                _ => return Err("allowlist entry without a string address".into()),
            },
            _ => return Err("allowlist entry is not an object".into()),
        }
    }
    Ok(None)
}

/// Safe configuration selectors and the kinds each one changes (a call from the account to itself).
fn safe_config(sel: &str) -> Option<(&'static str, &'static [&'static str])> {
    Some(match sel {
        "0x0d582f13" => ("addOwnerWithThreshold", &["owners", "threshold"]),
        "0xf8dc5dd9" => ("removeOwner", &["owners", "threshold"]),
        "0xe318b52b" => ("swapOwner", &["owners"]),
        "0x694e80c3" => ("changeThreshold", &["threshold"]),
        "0x610b5925" => ("enableModule", &["modules"]),
        "0xe009cfde" => ("disableModule", &["modules"]),
        "0xe19a9dd9" => ("setGuard", &["guard"]),
        "0xe068df37" => ("setModuleGuard", &["guard"]),
        "0xf08a0323" => ("setFallbackHandler", &["fallback_handler"]),
        _ => return None,
    })
}

struct Run {
    checks: Vec<Value>,
    failed: Option<(String, String)>,
    review: Option<(String, String)>,
}

enum Outcome {
    Pass(String),
    Fail(&'static str, String),
    Review(&'static str, String),
}
use Outcome::*;

impl Run {
    fn run(&mut self, id: &str, label: &str, f: impl FnOnce() -> Res<Outcome>) -> Res<()> {
        if self.failed.is_some() {
            self.checks.push(check(id, label, "skipped", "Not evaluated: an earlier check denied the request.", "local"));
            return Ok(());
        }
        let (status, detail, code) = match f()? {
            Pass(d) => ("pass", d, None),
            Fail(c, d) => ("fail", d, Some(c)),
            Review(c, d) => ("review", d, Some(c)),
        };
        self.checks.push(check(id, label, status, &detail, "local"));
        match (status, code) {
            ("fail", Some(c)) => self.failed = Some((c.into(), detail)),
            ("review", Some(c)) if self.review.is_none() => self.review = Some((c.into(), detail)),
            _ => {}
        }
        Ok(())
    }
}

fn asset_outcome(a: crate::asset::Asset) -> Outcome {
    match a {
        crate::asset::Asset::Pass(d) => Pass(d),
        crate::asset::Asset::Fail(c, d) => Fail(c, d),
        crate::asset::Asset::Review(c, d) => Review(c, d),
    }
}

fn check(id: &str, label: &str, status: &str, detail: &str, enforcement: &str) -> Value {
    json!({ "id": id, "label": label, "status": status, "detail": detail, "enforcement": enforcement })
}

const SWAP_OWNER: &str = "0xe318b52b";

/// The address in 32-byte argument `i` of the calldata, lowercase, or None when it is not an address.
pub(crate) fn address_arg(data: &str, i: usize) -> Option<String> {
    let d = data.to_ascii_lowercase();
    let w = d.get(10 + 64 * i..74 + 64 * i)?;
    let hexd = |c: u8| c.is_ascii_digit() || (b'a'..=b'f').contains(&c);
    if w.starts_with("000000000000000000000000") && w.bytes().all(hexd) {
        Some(format!("0x{}", &w[24..]))
    } else {
        None
    }
}

/// Making an account fully bound (mirror of the reference ownerSwapCheck): swapOwner that replaces a key owner with
/// a checked timelock. Returns the outcome and whether the swap passed.
fn owner_swap_check(p: &Value, data: &str, env: &Value, now: i64) -> Res<(Outcome, bool)> {
    use crate::asset::{bool_of, int_of, list_of, record_of, str_of};
    let raw = match env.get("owner_swap") {
        None | Some(Value::Null) => return Ok((Fail("PS_STATE_001", "The new owner could not be read from the chain, so the request fails closed.".into()), false)),
        v => record_of(v, "owner_swap")?,
    };
    const MAX: i64 = 60;
    let age = now - int_of(raw.get("observed_at"), "owner_swap.observed_at")?;
    if age > MAX {
        return Ok((Fail("PS_STATE_001", format!("The owner swap read is {age}s old; maximum is {MAX}s.")), false));
    }
    let addrs = |k: &str| -> Res<Vec<String>> {
        let what = format!("owner_swap.{k}");
        list_of(raw.get(k), &what)?.iter().enumerate().map(|(i, a)| str_of(Some(a), &format!("{what}[{i}]")).map(lower)).collect()
    };
    let old_owner = lower(str_of(raw.get("old_owner"), "owner_swap.old_owner")?);
    let new_owner = lower(str_of(raw.get("new_owner"), "owner_swap.new_owner")?);
    let role = str_of(raw.get("old_owner_role"), "owner_swap.old_owner_role")?.to_owned();
    let has_code = bool_of(raw.get("new_owner_has_code"), "owner_swap.new_owner_has_code")?;
    let known = bool_of(raw.get("code_known"), "owner_swap.code_known")?;
    let delay = int_of(raw.get("min_delay_seconds"), "owner_swap.min_delay_seconds")?;
    let admins = if raw.get("admins") == Some(&Value::Null) { None } else { Some(addrs("admins")?) };
    let proposers = addrs("proposers")?;
    let cancellers = addrs("cancellers")?;
    let open = bool_of(raw.get("executor_open"), "owner_swap.executor_open")?;
    if address_arg(data, 1).as_deref() != Some(old_owner.as_str()) || address_arg(data, 2).as_deref() != Some(new_owner.as_str()) {
        return Ok((Fail("PS_STATE_001", "The chain read is for a different owner swap than this call, so the request fails closed.".into()), false));
    }
    if role != "key" {
        let who = if role == "palisec" { "Palisec's co-signer" } else { "a contract owner" };
        return Ok((Fail("PS_SAFE_001", format!("swapOwner would replace {who}; only a key owner can be replaced by a timelock.")), false));
    }
    if !has_code {
        return Ok((Fail("PS_SAFE_001", format!("swapOwner would make {new_owner} an owner, which is a key, not a timelock.")), false));
    }
    if !known {
        return Ok((Fail("PS_SAFE_002", format!("{new_owner} is not the known TimelockController (OpenZeppelin 4.9.6, deployed directly), so what it allows cannot be checked.")), false));
    }
    let tg = p.get("treasury_guard");
    let lock = if tg.and_then(|t| t.get("enabled")) == Some(&Value::Bool(true)) {
        tg.and_then(|t| t.get("locked_until")).and_then(int).ok_or("policy.treasury_guard.locked_until must be an integer")?
    } else {
        0
    };
    let remaining = (lock - now).max(0);
    if delay < remaining {
        return Ok((Fail("PS_SAFE_003", format!("The timelock's minimum delay is {delay}s, shorter than the {remaining}s left on the treasury guard's lock.")), false));
    }
    let Some(admins) = admins else {
        return Ok((Fail("PS_SAFE_004", "It cannot be shown that nobody but the timelock itself holds its admin role.".into()), false));
    };
    if !admins.is_empty() {
        return Ok((Fail("PS_SAFE_004", format!("{} holds the timelock's admin role and could grant roles at any time.", admins.join(", "))), false));
    }
    let only = |l: &Vec<String>| !l.is_empty() && l.iter().all(|a| *a == old_owner);
    if !only(&proposers) || !only(&cancellers) {
        let list = |l: &Vec<String>| if l.is_empty() { "none".to_owned() } else { l.join(", ") };
        return Ok((Fail("PS_SAFE_005", format!("Only the owner being replaced ({old_owner}) may propose and cancel; the timelock has proposers {} and cancellers {}.", list(&proposers), list(&cancellers))), false));
    }
    if !open {
        return Ok((Fail("PS_SAFE_005", "The timelock's executor role is not open to anyone.".into()), false));
    }
    Ok((Pass(format!("swapOwner replaces the key {old_owner} with timelock {new_owner}: a {delay}s minimum delay ({remaining}s left on the lock), no admin, {old_owner} the only proposer and canceller, anyone may execute. It binds the account further.")), true))
}

pub fn evaluate(policy: &Value, intent: &Value, state: &Value, env: &Value) -> Res<Value> {
    // Typed inputs. The server builds these; anything malformed is an engine error (fails closed).
    let request_id = s(intent, "request_id")?;
    let agent_id = s(intent, "agent_id")?;
    let chain_id = int(field(intent, "chain_id")?).ok_or("chain_id must be an integer")?;
    let from = s(intent, "from")?;
    let to = s(intent, "to")?;
    let value_wei = s(intent, "value_wei")?;
    let data = s(intent, "data")?;
    let deadline = n(intent, "deadline")?;

    let now = n(env, "now")?;
    let fee_estimate = match field(env, "fee_estimate_wei")? {
        Value::Null => None,
        Value::String(v) => Some(v.as_str()),
        _ => return Err("fee_estimate_wei must be a string or null".into()),
    };
    let eth_usd = match field(env, "eth_usd")? {
        Value::Null => None,
        v @ Value::Object(_) => Some((s(v, "price_micros")?, n(v, "observed_at")?)),
        _ => return Err("eth_usd must be an object or null".into()),
    };
    let verified_code = obj(env, "verified_code")?;
    let emergency_stop = b(env, "emergency_stop")?;
    let paused_agents = strings(env, "paused_agents")?;

    let seen_ids = strings(state, "seen_request_ids")?;
    let calldata_seen = obj(state, "calldata_seen")?;
    let intent_seen = obj(state, "intent_seen")?;

    // Expire stale reservations before reading budget state.
    let mut reservations: Vec<Value> = Vec::new();
    for r in arr(state, "reservations")? {
        let st = s(r, "state")?;
        let expires = n(r, "expires_at")?;
        let mut r = r.clone();
        if st == "reserved" && expires <= now {
            r.as_object_mut().ok_or("reservation must be an object")?.insert("state".into(), json!("released"));
        }
        reservations.push(r);
    }

    let mut usd = BigUint::default();
    let mut fee = BigUint::default();
    let value = if is_uint(value_wei) { big(value_wei) } else { BigUint::default() };
    let selector = selector_of(data);
    let to_lower = lower(to);

    let mut r = Run { checks: Vec::new(), failed: None, review: None };

    // Field accessors on the policy; only reached once the policy has validated.
    let p = policy;
    let pint = |path: &[&str]| -> Res<i64> {
        let mut v = p;
        for k in path {
            v = field(v, k)?;
        }
        int(v).ok_or_else(|| format!("policy.{} must be an integer", path.join(".")))
    };
    let pstr = |path: &[&str]| -> Res<String> {
        let mut v = p;
        for k in path {
            v = field(v, k)?;
        }
        v.as_str().map(str::to_owned).ok_or_else(|| format!("policy.{} must be a string", path.join(".")))
    };

    r.run("policy", "Active, valid policy", || {
        let truthy = match p {
            Value::Null | Value::Bool(false) => false,
            Value::Number(x) => x.as_f64() != Some(0.0),
            Value::String(x) => !x.is_empty(),
            _ => true,
        };
        if !truthy {
            return Ok(Fail("PS_POLICY_001", "No policy is configured. A missing policy is never treated as allow-all.".into()));
        }
        let errs = validate(p);
        if let Some((path, msg)) = errs.first() {
            return Ok(Fail("PS_POLICY_001", format!("Policy failed schema validation: {path} {msg}.")));
        }
        let status = pstr(&["status"])?;
        if status != "active" {
            return Ok(Fail("PS_POLICY_001", format!("Policy status is \"{status}\", not active.")));
        }
        Ok(Pass(format!("{} v{} is active.", pstr(&["policy_id"])?, pint(&["version"])?)))
    })?;

    r.run("schema", "Request schema", || {
        let bad: Option<String> = if !is_address(from) {
            Some("from".into())
        } else if !is_address(to) {
            Some("to".into())
        } else if !is_uint(value_wei) {
            Some("value_wei".into())
        } else if !is_hex(data) {
            Some("data".into())
        } else if (data.len() - 2) / 2 > MAX_CALLDATA_BYTES {
            Some("data (too long)".into())
        } else if request_id.is_empty() {
            Some("request_id".into())
        } else if intent.get("x402_payment").is_some() {
            crate::x402::schema_bad(intent)
        } else {
            None
        };
        Ok(match bad {
            Some(f) => Fail("PS_REQUEST_001", format!("Invalid field: {f}.")),
            None => Pass("All fields well-formed and within size bounds.".into()),
        })
    })?;

    r.run("replay", "Request identity, deadline, replay", || {
        if seen_ids.iter().any(|x| x == request_id) {
            return Ok(Fail("PS_REPLAY_001", format!("request_id {request_id} was already evaluated.")));
        }
        if deadline <= now {
            return Ok(Fail("PS_REPLAY_001", format!("Deadline {deadline} has passed (now {now}).")));
        }
        Ok(Pass(format!("New request; {}s until deadline.", deadline - now)))
    })?;

    r.run("active", "Emergency stop and agent status", || {
        if emergency_stop {
            return Ok(Fail("PS_PAUSED_001", "Global emergency stop is active. All new protected executions are denied.".into()));
        }
        if paused_agents.iter().any(|a| a == agent_id) {
            return Ok(Fail("PS_PAUSED_001", format!("Agent {agent_id} is paused.")));
        }
        Ok(Pass("No emergency stop; agent is active.".into()))
    })?;

    r.run("account_stop", "Emergency stop engaged by the account on the registry", || {
        use crate::asset::{bool_of, int_of, record_of};
        let raw = match env.get("registry_stop") {
            None => return Ok(Pass("The account does not publish to a policy registry.".into())),
            Some(Value::Null) => return Ok(Fail("PS_STATE_001", "The account's stop on the policy registry could not be read, so the request fails closed.".into())),
            v => record_of(v, "registry_stop")?,
        };
        let held = bool_of(raw.get("held_by_account"), "registry_stop.held_by_account")?;
        let age = now - int_of(raw.get("observed_at"), "registry_stop.observed_at")?;
        const MAX: i64 = 60;
        if age > MAX {
            return Ok(Fail("PS_STATE_001", format!("The registry read is {age}s old; maximum is {MAX}s.")));
        }
        if !held {
            return Ok(Pass("No stop engaged by the account on the registry.".into()));
        }
        let exits: Vec<String> = match p.get("loss_limit").and_then(|l| l.get("exit_addresses")) {
            Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).map(lower).collect(),
            _ => Vec::new(),
        };
        let recipient = match selector.as_deref() {
            None => Some(to_lower.clone()),
            Some("0xa9059cbb") if value == BigUint::default() => crate::loss::transfer_recipient(data),
            _ => None,
        };
        if let Some(rcp) = recipient.filter(|r| exits.contains(r)) {
            return Ok(Pass(format!("The account engaged its stop; a withdrawal to exit address {rcp} stays allowed.")));
        }
        Ok(Fail("PS_PAUSED_001", "The account engaged its emergency stop on the registry. Nothing that adds risk is co-signed until the account lifts it.".into()))
    })?;

    r.run("control", "Control of the account (Standard No. 1)", || {
        use crate::asset::{bool_of, int_of, record_of, str_of};
        let Some(bf) = p.get("control_binding").and_then(|b| b.get("fingerprint")).and_then(Value::as_str) else {
            return Ok(Pass("The policy is not bound to a control fingerprint.".into()));
        };
        let raw = match env.get("control") {
            None | Some(Value::Null) => return Ok(Fail("PS_STATE_001", "The account's control fingerprint could not be read, so the request fails closed.".into())),
            v => record_of(v, "control")?,
        };
        let guarded = bool_of(raw.get("guarded"), "control.guarded")?;
        let age = now - int_of(raw.get("observed_at"), "control.observed_at")?;
        let fp = lower(str_of(raw.get("fingerprint"), "control.fingerprint")?);
        const MAX: i64 = 60;
        if age > MAX {
            return Ok(Fail("PS_STATE_001", format!("The control read is {age}s old; maximum is {MAX}s.")));
        }
        if !guarded {
            return Ok(Fail("PS_CONTROL_001", "The resolver reports this control path as unguarded, so no grant can be trusted.".into()));
        }
        if fp != lower(bf) {
            return Ok(Fail("PS_CONTROL_001", format!("Control of the account changed since the policy was published (fingerprint {fp}). Grants from the earlier controller are refused until the current controller publishes the policy again.")));
        }
        Ok(Pass("Control fingerprint matches the published policy.".into()))
    })?;

    r.run("chain", "Chain and account binding", || {
        let pc = pint(&["account", "chain_id"])?;
        if chain_id != pc {
            return Ok(Fail("PS_TARGET_001", format!("Chain {chain_id} does not match policy chain {pc}.")));
        }
        if lower(from) != lower(&pstr(&["account", "address"])?) {
            return Ok(Fail("PS_POLICY_001", "Sender is not the account this policy protects.".into()));
        }
        Ok(Pass(format!("Chain {chain_id}; account matches.")))
    })?;

    r.run("denylist", "Explicit deny rules", || {
        let deny = p["contracts"]["denylist"].as_array().ok_or("denylist must be an array")?;
        if deny.iter().any(|a| a.as_str().map(lower).as_deref() == Some(to_lower.as_str())) {
            return Ok(Fail("PS_POLICY_002", "Target is on the explicit denylist. Deny overrides allow.".into()));
        }
        Ok(Pass("No deny rule matched.".into()))
    })?;

    r.run("deny_feed", "Imported deny lists", || {
        let feed = match env.get("deny_feed") {
            None => return Ok(Pass("No imported deny list is applied.".into())),
            Some(Value::Array(a)) if a.iter().all(Value::is_string) => a,
            _ => return crate::asset::bad("deny_feed must be an array of strings"),
        };
        let set: std::collections::HashSet<String> = feed.iter().filter_map(Value::as_str).map(lower).collect();
        if set.contains(&to_lower) {
            return Ok(Fail("PS_POLICY_003", format!("Target {to_lower} is on an imported deny list.")));
        }
        let d = data.to_ascii_lowercase();
        let mut i = 10;
        while i + 64 <= d.len() {
            let w = &d[i..i + 64];
            if w.starts_with("000000000000000000000000") && w[24..].bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) {
                let a = format!("0x{}", &w[24..]);
                if set.contains(&a) {
                    return Ok(Fail("PS_POLICY_003", format!("The call names {a}, which is on an imported deny list.")));
                }
            }
            i += 64;
        }
        Ok(Pass(format!("No address in the call is on the imported deny lists ({} entries).", set.len())))
    })?;

    // Making an account fully bound: a swapOwner to a timelock that passes every check is the one owner change allowed
    // without account_config; it binds the account further, so the allowlist and selector checks do not apply to it.
    let mut bound_swap = false;
    r.run("account_config", "Changes to the account's own configuration", || {
        let hit = match &selector {
            Some(sel) if to_lower == lower(from) => safe_config(sel),
            _ => None,
        };
        let Some((name, kinds)) = hit else {
            return Ok(Pass("Not a change to the account's own configuration.".into()));
        };
        let allowed: Vec<&str> = match p.get("account_config").and_then(|a| a.get("allow")) {
            Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).collect(),
            _ => Vec::new(),
        };
        let missing: Vec<&str> = kinds.iter().copied().filter(|k| !allowed.contains(k)).collect();
        if !missing.is_empty() && selector.as_deref() == Some(SWAP_OWNER) && env.get("owner_swap").is_some() {
            let (out, ok) = owner_swap_check(p, data, env, now)?;
            bound_swap = ok;
            return Ok(out);
        }
        if !missing.is_empty() {
            return Ok(Fail("PS_SAFE_001", format!("{name} changes the account's {}; the policy does not allow it.", missing.join(" and ").replacen('_', " ", 1))));
        }
        Ok(Pass(format!("{name} is a configuration change the policy allows ({}).", kinds.join(", "))))
    })?;

    // x402 payments: a payment signature, or the one capped Permit2 approval payments need, is decided by the payment
    // rules; neither needs an allowlist entry.
    let mut pay_mode: Option<crate::x402::Mode> = None;
    let mut pay_usd = BigUint::default();
    r.run("payment", "x402 payment (Permit2 witness transfer through Tender)", || {
        let (out, mode, u) = crate::x402::check(policy, intent, env, now, selector.as_deref(), data)?;
        pay_mode = mode;
        pay_usd = u;
        Ok(asset_outcome(out))
    })?;
    let paying = pay_mode == Some(crate::x402::Mode::Payment);
    let approving = pay_mode == Some(crate::x402::Mode::Permit2Approval);
    let skip = if approving { Some(crate::x402::PERMIT2) } else { None };

    let entry = find_entry(policy, &to_lower)?;
    let require_code = entry.and_then(|e| e.get("require_verified_code")).and_then(Value::as_bool).unwrap_or(false);

    r.run("target", "Target contract allowlist", || {
        if paying {
            return Ok(Pass("An x402 payment signature, not a call; the payment rules decide it.".into()));
        }
        if approving {
            return Ok(Pass("A capped Permit2 approval for x402 payments; no allowlist entry is needed.".into()));
        }
        if bound_swap {
            return Ok(Pass("The account's own owner swap to a checked timelock; no allowlist entry is needed.".into()));
        }
        if entry.is_none() {
            return Ok(Fail("PS_TARGET_001", "Target is not on the allowlist; default is deny.".into()));
        }
        if require_code && verified_code.get(&to_lower) != Some(&Value::Bool(true)) {
            return Ok(Fail("PS_TARGET_001", "Target requires verified code, and verification is missing or failed.".into()));
        }
        Ok(Pass(if require_code { "Allowlisted; code verified per the chain environment's report." } else { "Allowlisted." }.into()))
    })?;

    r.run("method", "Function selector", || {
        if paying {
            return Ok(Pass("A payment signature carries no calldata.".into()));
        }
        if approving {
            return Ok(Pass("approve to Permit2, within the x402 allowance cap.".into()));
        }
        let Some(sel) = &selector else {
            return Ok(Pass("Native transfer (no calldata).".into()));
        };
        if bound_swap {
            return Ok(Pass("swapOwner to a checked timelock.".into()));
        }
        // setApprovalForAll(operator, true): an unlimited approval, denied even when allowlisted. Revoking stays allowed.
        if sel == "0xa22cb465" {
            let d = intent["data"].as_str().unwrap_or("").to_ascii_lowercase();
            if d.get(74..138).is_some_and(|w| w.bytes().any(|c| c != b'0')) {
                return Ok(Fail("PS_APPROVAL_001", "setApprovalForAll grants an operator every token of the collection; it is denied like an unlimited approval.".into()));
            }
        }
        let sels = entry.and_then(|e| e.get("selectors")).and_then(Value::as_array).ok_or("selectors must be an array")?;
        if sels.iter().any(|x| x.as_str() == Some(sel.as_str())) {
            return Ok(Pass(format!("Selector {sel} is allowed.")));
        }
        if p["human_approval"]["require_for_unknown_methods"] == Value::Bool(true) {
            return Ok(Review("PS_HUMAN_001", format!("Selector {sel} is not allowlisted; policy routes unknown methods to human review.")));
        }
        Ok(Fail("PS_METHOD_001", format!("Selector {sel} is not allowed.")))
    })?;

    // Proven on Zolva: read once, after the policy has validated. Malformed input is an engine error.
    let proven: std::cell::Cell<Option<bool>> = std::cell::Cell::new(None);
    let unlocked = || -> Res<bool> {
        if let Some(u) = proven.get() {
            return Ok(u);
        }
        let u = crate::proven::unlocked(p, env, now)?;
        proven.set(Some(u));
        Ok(u)
    };

    r.run("value", "Per-transaction value limit", || {
        let un = unlocked()?;
        let max = big(&crate::proven::limit(p, un, "max_transaction_value_wei")?);
        let note = if un { crate::proven::NOTE } else { "" };
        if value > max {
            return Ok(Fail("PS_BUDGET_001", format!("Value {value} wei exceeds the per-transaction limit of {max} wei.{note}")));
        }
        Ok(Pass(format!("{value} wei \u{2264} {max} wei.{note}")))
    })?;

    r.run("fee", "Fee estimate", || {
        if paying {
            return Ok(Pass("A payment signature: Tender's relayer pays the gas; the account pays no ETH.".into()));
        }
        let Some(f) = fee_estimate.filter(|f| is_uint(f)) else {
            return Ok(Fail("PS_FEE_001", "Fee estimate unavailable. An unknown fee is never treated as zero.".into()));
        };
        fee = big(f);
        let max = big(&pstr(&["limits", "max_gas_cost_wei"])?);
        if fee > max {
            return Ok(Fail("PS_BUDGET_001", format!("Estimated fee {fee} wei exceeds the gas limit of {max} wei.")));
        }
        Ok(Pass(format!("Estimated fee {fee} wei \u{2264} {max} wei.")))
    })?;

    r.run("price", "Price freshness", || {
        if paying {
            usd = pay_usd.clone();
            return Ok(Pass(format!("Exposure: {} (the payment, priced by the payment check).", format_usd(&usd))));
        }
        let Some((price, observed_at)) = eth_usd else {
            return Ok(Fail("PS_STATE_001", "No price available. USD limits cannot be enforced, so the request fails closed.".into()));
        };
        let age = now - observed_at;
        let max_age = pint(&["limits", "max_price_age_seconds"])?;
        if age > max_age {
            return Ok(Fail("PS_STATE_001", format!("Price is {age}s old; maximum is {max_age}s.")));
        }
        usd = wei_to_usd_micros(&(&value + &fee), &big_strict(price)?);
        Ok(Pass(format!("Price is {age}s old. Exposure: {} (value + fee).", format_usd(&usd))))
    })?;

    r.run("spend", "Token spend (simulated outflows and open allowances, in USD)", || {
        if paying {
            return Ok(asset_outcome(crate::x402::spend(policy, &usd)));
        }
        let (outcome, add) = crate::spend::check(policy, env, now, selector.as_deref(), &value, &usd, skip)?;
        usd += add;
        Ok(match outcome {
            crate::asset::Asset::Pass(d) => Pass(d),
            crate::asset::Asset::Fail(c, d) => Fail(c, d),
            crate::asset::Asset::Review(c, d) => Review(c, d),
        })
    })?;

    r.run("budget", "Rolling hourly budget (atomic reservation)", || {
        let since = now - WINDOW_SECONDS;
        let mut used = BigUint::default();
        for x in &reservations {
            if s(x, "state")? != "released" && n(x, "created_at")? > since {
                used += big_strict(s(x, "amount_usd_micros")?)?;
            }
        }
        let un = unlocked()?;
        let max = big(&crate::proven::limit(p, un, "hourly_budget_usd_micros")?);
        let note = if un { crate::proven::NOTE } else { "" };
        let total = &used + &usd;
        if total > max {
            return Ok(Fail(
                "PS_BUDGET_001",
                format!("{} used + {} requested exceeds the {} hourly budget.{note}", format_usd(&used), format_usd(&usd), format_usd(&max)),
            ));
        }
        Ok(Pass(format!("{} of {} after this reservation.{note}", format_usd(&total), format_usd(&max))))
    })?;

    r.run("pending", "Pending operation limit", || {
        let mut open = 0i64;
        for x in &reservations {
            let st = s(x, "state")?;
            if st == "reserved" || st == "pending_approval" {
                open += 1;
            }
        }
        let max = pint(&["limits", "max_pending_operations"])?;
        if open >= max {
            return Ok(Fail("PS_RATE_001", format!("{open} operations pending; limit is {max}.")));
        }
        Ok(Pass(format!("{open} of {max} pending slots in use.")))
    })?;

    let (calldata_key, intent_key) = crate::x402::loop_keys(intent, agent_id, &to_lower, data, selector.as_deref(), value_wei);

    r.run("loop", "Repeated calldata and intent", || {
        if let Some(c) = calldata_seen.get(&calldata_key) {
            let c = int(c).ok_or("calldata_seen values must be integers")?;
            let cd = pint(&["cooldowns", "identical_calldata_seconds"])?;
            if now - c < cd {
                return Ok(Fail("PS_LOOP_001", format!("Identical calldata seen {}s ago; cooldown is {cd}s.", now - c)));
            }
        }
        if let Some(i) = intent_seen.get(&intent_key) {
            let i = int(i).ok_or("intent_seen values must be integers")?;
            let id = pint(&["cooldowns", "identical_intent_seconds"])?;
            if now - i < id {
                return Ok(Fail("PS_LOOP_001", format!("Equivalent intent seen {}s ago; cooldown is {id}s.", now - i)));
            }
        }
        Ok(Pass("No repeat within the cooldown windows.".into()))
    })?;

    r.run("asset", "Asset safety (simulated balance changes, sell leg, tax, approvals)", || {
        if paying && p.get("asset_safety").and_then(|a| a.get("enabled")) == Some(&Value::Bool(true)) {
            return Ok(Pass("A payment signature: no transaction to simulate; the payment check bounds what can leave the account.".into()));
        }
        Ok(match crate::asset::check(policy, intent, env, now, selector.as_deref(), skip)? {
            crate::asset::Asset::Pass(d) => Pass(d),
            crate::asset::Asset::Fail(c, d) => Fail(c, d),
            crate::asset::Asset::Review(c, d) => Review(c, d),
        })
    })?;

    r.run("treasury", "Treasury guard (project-token destinations, daily sell cap, approvals, liquidity)", || {
        if paying {
            return Ok(asset_outcome(crate::x402::treasury(policy, intent)));
        }
        Ok(match crate::treasury::check(policy, env, now)? {
            crate::asset::Asset::Pass(d) => Pass(d),
            crate::asset::Asset::Fail(c, d) => Fail(c, d),
            crate::asset::Asset::Review(c, d) => Review(c, d),
        })
    })?;

    r.run("recovery", "Recoverable with the recovery provider (checkpoint, guardian)", || {
        Ok(match crate::recovery::check(policy, env, now)? {
            crate::asset::Asset::Pass(d) => Pass(d),
            crate::asset::Asset::Fail(c, d) => Fail(c, d),
            crate::asset::Asset::Review(c, d) => Review(c, d),
        })
    })?;

    r.run("loss", "Loss limit (account value against the window's peak)", || {
        let pay = if paying { crate::x402::outflow(intent) } else { None };
        Ok(match crate::loss::check(policy, intent, env, now, selector.as_deref(), &value, pay)? {
            crate::asset::Asset::Pass(d) => Pass(d),
            crate::asset::Asset::Fail(c, d) => Fail(c, d),
            crate::asset::Asset::Review(c, d) => Review(c, d),
        })
    })?;

    r.run("token_safety", "Token safety (QProof reports for tokens acquired or approved)", || {
        if paying && p.get("token_safety").and_then(|t| t.get("enabled")) == Some(&Value::Bool(true)) {
            return Ok(Pass("A payment acquires and approves no token.".into()));
        }
        Ok(match crate::token_safety::check(policy, intent, env, now, selector.as_deref(), &usd)? {
            crate::asset::Asset::Pass(d) => Pass(d),
            crate::asset::Asset::Fail(c, d) => Fail(c, d),
            crate::asset::Asset::Review(c, d) => Review(c, d),
        })
    })?;

    r.run("human", "Human approval threshold", || {
        let t = big(&pstr(&["human_approval", "usd_threshold_micros"])?);
        if usd >= t {
            return Ok(Review("PS_HUMAN_001", format!("{} meets the {} approval threshold.", format_usd(&usd), format_usd(&t))));
        }
        Ok(Pass(format!("{} is below the {} approval threshold.", format_usd(&usd), format_usd(&t))))
    })?;

    let Run { mut checks, failed, review } = r;
    for (id, label) in LIVE_CHECKS {
        checks.push(check(id, label, "skipped", "Requires a live protected account. The simulator never signs or broadcasts.", "live"));
    }

    // Request IDs are consumed once the request is well-formed, whatever the decision.
    let schema_ok = checks.iter().any(|c| c["id"] == "schema" && c["status"] == "pass");
    let mut seen: Vec<Value> = seen_ids.iter().map(|x| json!(x)).collect();
    if schema_ok && !seen_ids.iter().any(|x| x == request_id) {
        seen.push(json!(request_id));
    }

    let policy_field = |k: &str| match policy {
        Value::Object(m) => m.get(k).cloned().unwrap_or(Value::Null),
        _ => Value::Null,
    };

    if let Some((code, message)) = failed {
        let mut next = state.as_object().ok_or("state must be an object")?.clone();
        next.insert("reservations".into(), Value::Array(reservations));
        next.insert("seen_request_ids".into(), Value::Array(seen));
        return Ok(json!({
            "request_id": request_id,
            "decision": "DENY",
            "reason_code": code,
            "policy_id": policy_field("policy_id"),
            "policy_version": policy_field("version"),
            "authorization_id": null,
            "transaction_hash": null,
            "retryable": retryable(&code),
            "message": message,
            "checks": checks,
            "next_state": next,
        }));
    }

    let policy_id = pstr(&["policy_id"])?;
    let version = pint(&["version"])?;
    let pending = review.is_some();
    let reservation = json!({
        "reservation_id": format!("ps_res_{}", &fingerprint(&format!("{request_id}|{version}"))[2..]),
        "request_id": request_id,
        "agent_id": agent_id,
        "policy_version": version,
        "amount_usd_micros": usd.to_string(),
        "created_at": now,
        "expires_at": now + RESERVATION_TTL_SECONDS,
        "state": if pending { "pending_approval" } else { "reserved" },
    });
    reservations.push(reservation);
    let mut cd = calldata_seen.clone();
    cd.insert(calldata_key, json!(now));
    let mut is = intent_seen.clone();
    is.insert(intent_key, json!(now));

    Ok(json!({
        "request_id": request_id,
        "decision": if pending { "REQUIRES_HUMAN_SIGNATURE" } else { "ALLOW" },
        "reason_code": review.as_ref().map(|r| r.0.clone()),
        "policy_id": policy_field("policy_id"),
        "policy_version": policy_field("version"),
        "authorization_id": if pending { Value::Null } else { json!(format!("ps_auth_{}", &fingerprint(&format!("{request_id}|{policy_id}|{version}"))[2..])) },
        "transaction_hash": null,
        "retryable": false,
        "message": match &review {
            Some((_, m)) => format!("{m} Nothing is signed until an approver signs this exact operation."),
            None => "Authorized. Budget reserved; signing and submission happen only on the protected path.".into(),
        },
        "checks": checks,
        "next_state": {
            "reservations": reservations,
            "seen_request_ids": seen,
            "calldata_seen": cd,
            "intent_seen": is,
        },
    }))
}
