import "server-only";
import type { RecoveryStatus } from "@palisec/policy-schema";
import { db } from "./db";

/*
 * External recovery provider (optional; off unless FEATURE_RECOVERY_PROVIDER=true). The schema's `recovery_provider`
 * rule asks whether an agent is recoverable with a provider: its workflow set, active, linked to the account, with a
 * recent checkpoint. A provider integration implements `readRecovery`. Without one, the provider reads as unavailable,
 * so a policy that requires it fails closed (PS_RECOVERY_003); nothing is ever allowed on a missing read.
 */

export interface RecoveryDetail extends RecoveryStatus {
  chain_id: number;
  owner: string | null;
  guardian_addresses: string[];
  head_sequence: number | null;
  url: string | null;
}

/** Parses a stored workflow ID ("" when none). */
export function parseWorkflowId(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  const s = String(v).trim();
  if (!/^[1-9][0-9]{0,18}$/.test(s)) throw new Error("recovery_workflow_id must be a positive whole number");
  return s;
}

/** The agent's workflow as the engines need it. No provider integration in this build: unavailable (null). */
export async function readRecovery(_chainId: number, _account: string, _workflowId: string | null, _members: string[]): Promise<RecoveryDetail | null> {
  return null;
}

/** Owners and admins who have been members for at least the loosening delay (or since the organization began). */
export async function memberAddresses(orgId: string): Promise<string[]> {
  const rows = await db()`
    SELECT u.address FROM memberships m JOIN users u ON u.id = m.user_id JOIN organizations o ON o.id = m.org_id
    WHERE m.org_id = ${orgId}::uuid AND m.role IN ('owner', 'admin')
      AND (m.created_at <= now() - make_interval(secs => o.loosening_delay_seconds) OR m.created_at <= o.created_at + interval '1 minute')`;
  return rows.map((r) => String(r.address));
}

export const toEngineInput = (d: RecoveryDetail | null): RecoveryStatus | null =>
  d === null
    ? null
    : { workflow_id: d.workflow_id, observed_at: d.observed_at, linked: d.linked, active: d.active, checkpoint_count: d.checkpoint_count, last_checkpoint_at: d.last_checkpoint_at, guardians: d.guardians };
