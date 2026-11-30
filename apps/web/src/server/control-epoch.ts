import "server-only";
import { createPublicClient, getAddress, isAddress, type Address, type Hex } from "viem";
import type { ControlBinding, ControlStatus, Policy } from "@palisec/policy-schema";
import type { MemberContext } from "./access";
import { CHAINS, chainTransport, type ChainId } from "./config";
import { db } from "./db";
import { HttpError, logEvent } from "./http";
import { MAINNET } from "@/lib/networks";

/*
 * Control binding (schema 1.7): owner-side authority bound to a Department of Jazz Standard No. 1 control
 * fingerprint. The resolver is read from chain for every decision on a bound policy and for every owner-side
 * action (publishing, queueing a change, approving a held operation, agent keys, members, holder mandates).
 * When control changed, nothing is published, queued or approved until the current controller publishes the
 * policy again with the current fingerprint. Unreadable or unguarded: refused (fail closed).
 */

/** Standard No. 1 v1.2 resolvers this deployment trusts. Any other resolver reads as unavailable. */
export const TRUSTED_RESOLVERS: Partial<Record<ChainId, Address[]>> = {
  [MAINNET]: [
    "0x7b9F2Ef16eAEa276eE9f2884A22A1b33A470c959", // v1.2, AccountV3
    "0x72f131f6dBF783e8ff002D4a27Db15f6a9133f28", // v1.2, AccountV3 + IndenturedAccount
  ],
};

const CONTROL_ABI = [
  {
    type: "function",
    name: "controlOf",
    stateMutability: "view",
    inputs: [{ name: "token", type: "address" }, { name: "tokenId", type: "uint256" }],
    outputs: [
      {
        type: "tuple",
        components: [
          { name: "root", type: "address" },
          { name: "fingerprint", type: "bytes32" },
          { name: "depth", type: "uint8" },
          { name: "guarded", type: "bool" },
        ],
      },
    ],
  },
] as const;
const SAFE_OWNERS_ABI = [{ type: "function", name: "getOwners", stateMutability: "view", inputs: [], outputs: [{ type: "address[]" }] }] as const;

const client = (chainId: ChainId) => createPublicClient({ transport: chainTransport(chainId, 6000) });
const trusted = (chainId: number, resolver: string) =>
  (TRUSTED_RESOLVERS[chainId as ChainId] ?? []).some((r) => r.toLowerCase() === resolver.toLowerCase());

/** The resolver's answer now, or null when it cannot be trusted or read. */
export async function readControl(chainId: number, b: ControlBinding): Promise<ControlStatus | null> {
  if (!(chainId in CHAINS) || !CHAINS[chainId as ChainId].enabled || !trusted(chainId, b.resolver)) return null;
  try {
    const c = await client(chainId as ChainId).readContract({
      address: getAddress(b.resolver),
      abi: CONTROL_ABI,
      functionName: "controlOf",
      args: [getAddress(b.token), BigInt(b.token_id)],
    });
    return { root: c.root.toLowerCase() as Address, fingerprint: c.fingerprint.toLowerCase() as Hex, guarded: c.guarded, observed_at: Math.floor(Date.now() / 1000) };
  } catch (e) {
    // The error name only: RPC error messages can carry the provider URL and its key.
    logEvent("warn", "control.read_failed", { chain_id: chainId, error: e instanceof Error ? e.name : "unknown" });
    return null;
  }
}

/**
 * Who controls a root: itself for an account without code or an EIP-7702 account (its own key), the owners of a
 * Safe. Anything else: null (no member can act for it).
 */
export async function controllersOf(chainId: number, root: Address): Promise<string[] | null> {
  try {
    const c = client(chainId as ChainId);
    const code = (await c.getCode({ address: root })) ?? "0x";
    if (code === "0x" || code.toLowerCase().startsWith("0xef0100")) return [root.toLowerCase()];
    const owners = await c.readContract({ address: root, abi: SAFE_OWNERS_ABI, functionName: "getOwners" });
    return owners.map((o) => o.toLowerCase());
  } catch {
    return null;
  }
}

const refused = (status: number, code: "PS_CONTROL_001" | "PS_STATE_001", message: string) => new HttpError(status, code, message, code === "PS_STATE_001");

/**
 * The member may act owner-side for a policy bound to `b`: the resolver is trusted and readable, the path is
 * guarded, the member's wallet controls the current root and, unless `rebind` is set (publishing a new
 * fingerprint), the fingerprint is still the one the policy was published with.
 */
export async function assertController(ctx: MemberContext, chainId: number, b: ControlBinding, opts: { rebind?: string } = {}) {
  const live = await readControl(chainId, b);
  if (!live) throw refused(503, "PS_STATE_001", "The account's control fingerprint could not be read from a trusted resolver, so nothing owner-side is accepted.");
  if (!live.guarded) throw refused(409, "PS_CONTROL_001", "The resolver reports the account's control path as unguarded, so nothing owner-side is accepted.");
  const expected = (opts.rebind ?? b.fingerprint).toLowerCase();
  if (live.fingerprint !== expected)
    throw refused(
      409,
      "PS_CONTROL_001",
      opts.rebind
        ? `The fingerprint in this version is not the current one (${live.fingerprint}). Publish it with the current fingerprint.`
        : `Control of the account changed (fingerprint ${live.fingerprint}). The current controller must publish the policy again before anything else is accepted.`,
    );
  const who = await controllersOf(chainId, live.root);
  if (!who) throw refused(503, "PS_STATE_001", "The controllers of the account's root could not be read, so nothing owner-side is accepted.");
  if (!isAddress(ctx.user.address) || !who.includes(ctx.user.address.toLowerCase()))
    throw refused(403, "PS_CONTROL_001", "Your wallet does not control the account's current root, so you cannot act for this policy.");
}

/** Active, bound policies of the organization, with their IDs. */
async function boundPolicies(orgId: string): Promise<{ id: string; doc: Policy }[]> {
  const rows = await db()`
    SELECT p.id::text AS id, v.document FROM policies p JOIN policy_versions v ON v.policy_id = p.id AND v.version = p.active_version
    WHERE p.org_id = ${orgId}::uuid AND p.disabled_at IS NULL AND v.document ? 'control_binding'`;
  return rows.map((r) => ({ id: String(r.id), doc: r.document as Policy }));
}

/**
 * Owner-side actions across the organization: every bound policy must still be controlled by this member.
 * `except`: the policy being published, which assertPublishControl checks (it may be the new controller's re-publish).
 */
export async function assertOrgControl(ctx: MemberContext, opts: { except?: string } = {}) {
  for (const b of await boundPolicies(ctx.orgId)) if (b.id !== opts.except) await assertController(ctx, b.doc.account.chain_id, b.doc.control_binding!);
}

/** Per bound policy: the binding and fingerprint verified when a change was queued (null: the change removes it). */
type EpochTag = Record<string, { chain: number; binding: ControlBinding } | null>;

/**
 * Tags a queued change with the control epoch it was checked in: the published bindings (which the caller has just
 * verified against the resolver), never a later read. `override`: the policy being published and its new binding.
 */
export async function tagPending(orgId: string, pendingId: string, override?: { policyId: string; chain: number; binding: ControlBinding | null }) {
  const tag: EpochTag = {};
  for (const b of await boundPolicies(orgId)) tag[b.id] = { chain: b.doc.account.chain_id, binding: b.doc.control_binding! };
  if (override) tag[override.policyId] = override.binding ? { chain: override.chain, binding: override.binding } : null;
  if (Object.keys(tag).length)
    await db()`UPDATE pending_changes SET control_epoch = ${JSON.stringify(tag)} WHERE id = ${pendingId}::uuid AND org_id = ${orgId}::uuid`;
}

/**
 * Of an organization's due changes, the ones that must not apply: queued in another control epoch (a binding's live
 * fingerprint differs from the one verified at queueing), untagged while the organization is bound, or queued
 * before a policy was bound. Null when a resolver cannot be read: then nothing applies.
 */
export async function staleChanges(orgId: string, rows: { id: string; control_epoch: string | null }[]): Promise<string[] | null> {
  const bound = await boundPolicies(orgId);
  const cache = new Map<string, ControlStatus | null>();
  const stale: string[] = [];
  for (const r of rows) {
    let tag: EpochTag | null = null;
    try {
      tag = r.control_epoch ? (JSON.parse(r.control_epoch) as EpochTag) : null;
    } catch {
      tag = null;
    }
    if (!tag || typeof tag !== "object") {
      if (bound.length) stale.push(r.id);
      continue;
    }
    const t = tag;
    if (bound.some((b) => !(b.id in t))) {
      stale.push(r.id);
      continue;
    }
    let ok = true;
    for (const e of Object.values(t)) {
      if (!e) continue;
      const key = `${e.chain}:${e.binding.resolver}:${e.binding.token}:${e.binding.token_id}`.toLowerCase();
      if (!cache.has(key)) cache.set(key, await readControl(e.chain, e.binding));
      const live = cache.get(key);
      if (!live) return null;
      if (!live.guarded || live.fingerprint !== e.binding.fingerprint.toLowerCase()) {
        ok = false;
        break;
      }
    }
    if (!ok) stale.push(r.id);
  }
  return stale;
}

/** Changes made without a member (holder mandates): only while control is unchanged and readable. */
export async function assertPolicyControl(p: Policy) {
  const b = p.control_binding;
  if (!b) return;
  const live = await readControl(p.account.chain_id, b);
  if (!live) throw refused(503, "PS_STATE_001", "The account's control fingerprint could not be read, so the change is not accepted.");
  if (!live.guarded || live.fingerprint !== b.fingerprint.toLowerCase())
    throw refused(409, "PS_CONTROL_001", "Control of the account changed: the current controller must publish the policy again first.");
}

/**
 * Publishing a version. The binding that applies is the new version's, or the one it removes. The member must
 * control the current root, and a new version that keeps a binding must carry the current fingerprint: that is how
 * a new controller takes over after a sale.
 */
export async function assertPublishControl(ctx: MemberContext, before: Policy | null, after: Policy) {
  const old = before?.control_binding;
  const next = after.control_binding;
  const chain = after.account.chain_id;
  // Removing the binding, or pointing it at another token, resolver or chain, is done only by the current
  // controller of the existing binding while its control is unchanged (so a sale cannot be escaped by rebinding).
  const sameTarget =
    !!old && !!next && before!.account.chain_id === chain && old.resolver.toLowerCase() === next.resolver.toLowerCase() &&
    old.token.toLowerCase() === next.token.toLowerCase() && old.token_id === next.token_id;
  if (old && !sameTarget) await assertController(ctx, before!.account.chain_id, old);
  if (next) {
    if (!trusted(chain, next.resolver)) throw refused(422, "PS_CONTROL_001", "The control binding names a resolver this deployment does not trust.");
    // A new controller takes over by publishing the same binding with the current fingerprint.
    await assertController(ctx, chain, next, { rebind: next.fingerprint });
  }
}
