/**
 * Control epochs for pending changes (pure, unit-tested). A change queued in the loosening delay records, per bound
 * policy, every binding and fingerprint it was checked against; it applies only while all of them are still live and
 * every policy bound at apply time was checked against a binding with the same target.
 */
import type { ControlBinding, Policy } from "@palisec/policy-schema";

/** A binding with its chain. */
export type Checked = { chain: number; binding: ControlBinding };
/** Per bound policy: every binding (and fingerprint) verified when a change was queued; all must still be live. */
export type EpochTag = Record<string, Checked[]>;
/** The resolver's answer for a target, or null when it could not be read. */
export type Live = { guarded: boolean; fingerprint: string } | null;

export const targetKey = (c: Checked) => `${c.chain}:${c.binding.resolver}:${c.binding.token}:${c.binding.token_id}`.toLowerCase();
export const sameTarget = (a: Checked, b: Checked) => targetKey(a) === targetKey(b);

/**
 * What publishing `after` over `before` is checked against: a same-target re-publish (how a new controller takes
 * over) against its new fingerprint only; removing or re-targeting a binding against the existing binding too, so it
 * never applies once that binding's control has changed.
 */
export function publishChecks(before: Policy | null, after: Policy): Checked[] {
  const old = before?.control_binding ? { chain: before.account.chain_id, binding: before.control_binding } : null;
  const next = after.control_binding ? { chain: after.account.chain_id, binding: after.control_binding } : null;
  if (old && next && sameTarget(old, next)) return [next];
  return [old, next].filter((x): x is Checked => x !== null);
}

/** The tag for a change queued now: the published bindings, with the policy being published replaced by its checks. */
export function tagFor(bound: { id: string; checked: Checked }[], override?: { policyId: string; checks: Checked[] }): EpochTag | null {
  const tag: EpochTag = {};
  for (const b of bound) tag[b.id] = [b.checked];
  if (override) tag[override.policyId] = override.checks;
  for (const k of Object.keys(tag)) if (tag[k]!.length === 0) delete tag[k];
  return Object.keys(tag).length ? tag : null;
}

export function parseTag(raw: string | null): EpochTag | null {
  if (!raw) return null;
  try {
    const t = JSON.parse(raw) as unknown;
    if (typeof t !== "object" || t === null || Array.isArray(t)) return null;
    for (const v of Object.values(t)) if (!Array.isArray(v) || v.some((c) => !c || typeof c.chain !== "number" || !c.binding?.fingerprint)) return null;
    return t as EpochTag;
  } catch {
    return null;
  }
}

/** Every target a set of tags needs read. */
export const targetsOf = (tags: (EpochTag | null)[]): Checked[] => tags.flatMap((t) => (t ? Object.values(t).flat() : []));

/**
 * The due changes that must not apply, or null when a needed read failed (then nothing applies). `live` maps
 * targetKey to the resolver's answer.
 */
export function staleOf(rows: { id: string; tag: EpochTag | null }[], bound: { id: string; checked: Checked }[], live: Map<string, Live>): string[] | null {
  const stale: string[] = [];
  for (const r of rows) {
    const t = r.tag;
    if (!t) {
      if (bound.length) stale.push(r.id);
      continue;
    }
    if (bound.some((b) => !t[b.id]?.some((x) => sameTarget(x, b.checked)))) {
      stale.push(r.id);
      continue;
    }
    let ok = true;
    for (const c of Object.values(t).flat()) {
      const l = live.get(targetKey(c));
      if (l === undefined || l === null) return null;
      if (!l.guarded || l.fingerprint.toLowerCase() !== c.binding.fingerprint.toLowerCase()) {
        ok = false;
        break;
      }
    }
    if (!ok) stale.push(r.id);
  }
  return stale;
}
