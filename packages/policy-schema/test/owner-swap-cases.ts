/**
 * Named cases for making an account fully bound: a swapOwner from the account to itself that replaces its recovery
 * key with a timelock. Both engines run them (see the engine parity test).
 */
import { EMPTY_STATE, type Environment, type Intent, type OwnerSwapRead, type Policy } from "../src";
import { ACCOUNT, NOW, intent, sim } from "./spend-cases";
import { guardPolicy, tenv } from "./treasury-cases";

export const RECOVERY = "0xa1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";
export const AGENT_KEY = "0xb2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2";
export const TIMELOCK = "0xc3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3";
export const COSIGNER = "0x628fda166280b9e2c5e5fbd89fdddace626d8ec7";
const SENTINEL = "0x0000000000000000000000000000000000000001";
const SWAP_OWNER = "0xe318b52b";
const word = (a: string) => a.slice(2).toLowerCase().padStart(64, "0");
const LOCK_LEFT = 30 * 86400;

/** swapOwner(prevOwner, oldOwner, newOwner) from the account to itself. */
export function swapCall(oldOwner = RECOVERY, newOwner = TIMELOCK, prev = SENTINEL): Intent {
  return { ...intent(ACCOUNT, ""), data: `${SWAP_OWNER}${word(prev)}${word(oldOwner)}${word(newOwner)}` as Intent["data"] };
}

/** A timelock that passes every check: known code, a delay one day longer than the lock, no admin, the key proposes. */
export function goodRead(over: Partial<OwnerSwapRead> = {}): OwnerSwapRead {
  return {
    observed_at: NOW - 3,
    old_owner: RECOVERY,
    old_owner_role: "key",
    new_owner: TIMELOCK,
    new_owner_has_code: true,
    code_known: true,
    min_delay_seconds: LOCK_LEFT + 86400,
    admins: [],
    proposers: [RECOVERY],
    cancellers: [RECOVERY],
    executor_open: true,
    ...over,
  };
}

/** The treasury guard policy (lock 30 days from NOW) on its own; no allowlist entry for the account itself. */
export const swapPolicy = (): Policy => guardPolicy();
const swapEnv = (read: OwnerSwapRead | null | undefined): Environment => {
  const e = tenv(sim({ transfers_out: [] }));
  if (read !== undefined) e.owner_swap = read;
  return e;
};

export interface OwnerSwapCase { name: string; policy: Policy; intent: Intent; env: Environment; decision: string; code: string | null }

export const OWNER_SWAP_CASES: OwnerSwapCase[] = [
  { name: "replacing the recovery key with a timelock that passes every check is allowed", policy: swapPolicy(), intent: swapCall(), env: swapEnv(goodRead()), decision: "ALLOW", code: null },
  { name: "a delay exactly as long as the time left on the lock is enough", policy: swapPolicy(), intent: swapCall(), env: swapEnv(goodRead({ min_delay_seconds: LOCK_LEFT })), decision: "ALLOW", code: null },
  { name: "without a chain read, an owner swap stays PS_SAFE_001", policy: swapPolicy(), intent: swapCall(), env: swapEnv(undefined), decision: "DENY", code: "PS_SAFE_001" },
  { name: "an unreadable chain denies (fails closed)", policy: swapPolicy(), intent: swapCall(), env: swapEnv(null), decision: "DENY", code: "PS_STATE_001" },
  { name: "a stale chain read denies", policy: swapPolicy(), intent: swapCall(), env: swapEnv(goodRead({ observed_at: NOW - 61 })), decision: "DENY", code: "PS_STATE_001" },
  { name: "a read for a different new owner denies", policy: swapPolicy(), intent: swapCall(RECOVERY, AGENT_KEY), env: swapEnv(goodRead()), decision: "DENY", code: "PS_STATE_001" },
  { name: "wrong bytecode denies", policy: swapPolicy(), intent: swapCall(), env: swapEnv(goodRead({ code_known: false })), decision: "DENY", code: "PS_SAFE_002" },
  { name: "too short a delay denies", policy: swapPolicy(), intent: swapCall(), env: swapEnv(goodRead({ min_delay_seconds: LOCK_LEFT - 1 })), decision: "DENY", code: "PS_SAFE_003" },
  { name: "an admin left set denies", policy: swapPolicy(), intent: swapCall(), env: swapEnv(goodRead({ admins: [AGENT_KEY] })), decision: "DENY", code: "PS_SAFE_004" },
  { name: "admin holders that cannot be shown deny", policy: swapPolicy(), intent: swapCall(), env: swapEnv(goodRead({ admins: null })), decision: "DENY", code: "PS_SAFE_004" },
  { name: "a wrong proposer denies", policy: swapPolicy(), intent: swapCall(), env: swapEnv(goodRead({ proposers: [AGENT_KEY] })), decision: "DENY", code: "PS_SAFE_005" },
  { name: "a second proposer denies", policy: swapPolicy(), intent: swapCall(), env: swapEnv(goodRead({ proposers: [RECOVERY, AGENT_KEY] })), decision: "DENY", code: "PS_SAFE_005" },
  { name: "a wrong canceller denies", policy: swapPolicy(), intent: swapCall(), env: swapEnv(goodRead({ cancellers: [] })), decision: "DENY", code: "PS_SAFE_005" },
  { name: "an executor that is not open denies", policy: swapPolicy(), intent: swapCall(), env: swapEnv(goodRead({ executor_open: false })), decision: "DENY", code: "PS_SAFE_005" },
  { name: "replacing Palisec's co-signer stays PS_SAFE_001", policy: swapPolicy(), intent: swapCall(COSIGNER), env: swapEnv(goodRead({ old_owner: COSIGNER, old_owner_role: "palisec", proposers: [COSIGNER], cancellers: [COSIGNER] })), decision: "DENY", code: "PS_SAFE_001" },
  { name: "replacing an owner with a key stays PS_SAFE_001", policy: swapPolicy(), intent: swapCall(), env: swapEnv(goodRead({ new_owner_has_code: false, code_known: false })), decision: "DENY", code: "PS_SAFE_001" },
  { name: "without a treasury lock any delay outlasts it", policy: (() => { const p = swapPolicy(); p.treasury_guard!.enabled = false; return p; })(), intent: swapCall(), env: swapEnv(goodRead({ min_delay_seconds: 0 })), decision: "ALLOW", code: null },
  { name: "other owner changes stay PS_SAFE_001 with a chain read", policy: swapPolicy(), intent: { ...swapCall(), data: `0xf8dc5dd9${word(SENTINEL)}${word(RECOVERY)}${word("0x01")}` as Intent["data"] }, env: swapEnv(goodRead()), decision: "DENY", code: "PS_SAFE_001" },
];

export const OWNER_SWAP_STATE = EMPTY_STATE;
