"use client";

import { formatUsd, type CheckResult, type Decision } from "@palisec/policy-schema";
import { useState, type ReactNode } from "react";
import { Codes } from "../../ui";
import { Notice, Pill, type Tone } from "../kit";
import { ApiError } from "./session";

export interface LiveOperation {
  operation_id: string;
  request_id: string;
  agent_id: string;
  decision: Decision;
  reason_code: string | null;
  policy_id: string | null;
  policy_version: number | null;
  state: string;
  authorization_id: string | null;
  expires_at: string | null;
  message: string;
  checks: CheckResult[];
  created_at: string;
  transaction_hash?: string | null;
  details: {
    chain_id: number;
    account: string;
    target: string;
    value_wei: string;
    selector: string | null;
    data: string;
    gas_limit: number | null;
    fee_estimate_wei: string | null;
    exposure_usd_micros: string;
    request_hash: string;
    agent_name: string;
    decided_by: string | null;
    decided_at: string | null;
    /** Set once the operation went through a Palisec smart account: co-signed and handed to the bundler. */
    execution?: { user_op_hash: string | null; submitted_at: string | null; executed_at: string | null; success: boolean | null } | null;
  };
}

export const usd = (micros: string | number | null | undefined) => formatUsd(BigInt(micros ?? 0));

/** UTC, to the second: the console never shows ambiguous local times. */
export const utc = (iso: string | null | undefined) => (iso ? `${iso.replace("T", " ").slice(0, 19)} UTC` : "—");

export function ago(iso: string | null | undefined): string {
  if (!iso) return "never";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 0) return `in ${fmt(-s)}`;
  return `${fmt(s)} ago`;
}
function fmt(s: number) {
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

const STATE: Record<string, [Tone, string, string]> = {
  denied: ["deny", "■", "Denied"],
  authorized: ["allow", "→", "Authorized"],
  pending_approval: ["review", "◆", "Pending approval"],
  approved: ["allow", "✓", "Approved"],
  rejected: ["muted", "×", "Rejected"],
  cancelled: ["muted", "–", "Cancelled"],
  expired: ["muted", "–", "Approval expired"],
  authorization_expired: ["muted", "–", "Authorization expired"],
  submitted: ["review", "↗", "Submitted"],
  executed: ["allow", "✓", "Executed"],
  reverted: ["deny", "×", "Reverted"],
};

/**
 * What to show for an operation: once it went through the smart account, the execution outcome tells
 * more than the authorization's own state (which still reads "authorized" or "expired" afterwards).
 */
export function displayState(op: Pick<LiveOperation, "state" | "details">): string {
  const x = op.details.execution;
  if (!x) return op.state;
  if (x.executed_at) return x.success === false ? "reverted" : "executed";
  return x.user_op_hash ? "submitted" : op.state;
}

export function StatePill({ state }: { state: string }) {
  const [tone, glyph, text] = STATE[state] ?? ["muted", "·", state];
  return (
    <Pill key={state} tone={tone} className="animate-[c-pop_.4s_var(--ease-out-quint)]">
      <span aria-hidden className={state === "pending_approval" ? "animate-pulse" : ""}>{glyph}</span>
      {text}
    </Pill>
  );
}

const DECISION: Record<Decision, [Tone, string, string]> = {
  ALLOW: ["allow", "→", "Allow"],
  DENY: ["deny", "■", "Deny"],
  REQUIRES_HUMAN_SIGNATURE: ["review", "◆", "Review"],
};
export function DecisionPill({ decision }: { decision: Decision }) {
  const [tone, glyph, text] = DECISION[decision];
  return (
    <Pill tone={tone}>
      <span aria-hidden>{glyph}</span>
      {text}
    </Pill>
  );
}

export function LoadError({ error }: { error: ApiError | null }) {
  if (!error) return null;
  return <Notice tone="deny">{`${error.code}: ${error.message}`}</Notice>;
}

export function Loading({ what }: { what: string }) {
  return <p className="px-4 py-6 text-center font-utility text-[12.5px] text-dim">Loading {what}…</p>;
}

/** Runs an API action and reports its outcome in a notice; returns the result or null. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "allow" | "deny"; text: string } | null>(null);
  async function run<T>(fn: () => Promise<T>, success?: string | ((r: T) => string)): Promise<T | null> {
    setBusy(true);
    setNotice(null);
    try {
      const r = await fn();
      if (success) setNotice({ tone: "allow", text: typeof success === "function" ? success(r) : success });
      return r;
    } catch (e) {
      setNotice({ tone: "deny", text: e instanceof ApiError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : "Request failed" });
      return null;
    } finally {
      setBusy(false);
    }
  }
  const view: ReactNode = notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null;
  return { run, busy, notice: view, clear: () => setNotice(null) };
}

/** The evaluation sequence for one decision, in order. */
export function CheckList({ checks }: { checks: CheckResult[] }) {
  const glyph: Record<string, [string, string]> = {
    pass: ["→", "text-allow"],
    fail: ["■", "text-deny"],
    review: ["◆", "text-review"],
    skipped: ["·", "text-dim"],
  };
  return (
    <ol className="divide-y divide-line">
      {checks.map((c, i) => {
        const [g, cls] = glyph[c.status] ?? ["·", "text-dim"];
        return (
          <li key={`${c.id}-${i}`} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-2 py-2 text-[12.5px]">
            <span aria-hidden className={`font-mono ${cls}`}>{g}</span>
            <div className="min-w-0">
              <p className={c.status === "skipped" ? "text-muted" : "text-soft"}>
                {c.label} <span className="sr-only">({c.status})</span>
              </p>
              <p className="mt-0.5 text-[11.5px] leading-snug text-muted"><Codes text={c.detail} /></p>
              {c.id === "token_safety" ? <QproofReports reports={(c as { qproof?: QproofReport[] }).qproof} /> : null}
              {c.id === "payment" ? <PaymentRecord pay={(c as { x402?: PaymentInfo }).x402} /> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export type PaymentInfo = { token: string; amount: string; merchant: string; amount_out: string; fee: string; resource: string; resource_url?: string; nonce: string; deadline: number };

/** USDG base units (6 decimals) as dollars. */
export const usdgText = (units: string) => `$${(Number(units) / 1e6).toFixed(Number(units) < 10000 ? 4 : 2)}`;

/** What an x402 payment paid for, as its decision recorded it: merchant, amounts, token, fee and the resource. */
export function PaymentRecord({ pay }: { pay?: PaymentInfo }) {
  if (!pay) return null;
  return (
    <dl className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-[11.5px]">
      <dt className="text-dim">Merchant</dt>
      <dd className="break-all font-mono text-soft">{pay.merchant}</dd>
      <dt className="text-dim">Pays</dt>
      <dd className="text-soft">{usdgText(pay.amount_out)} USDG, Tender fee {usdgText(pay.fee)}</dd>
      <dt className="text-dim">At most</dt>
      <dd className="break-all font-mono text-soft">{pay.amount} of {pay.token}</dd>
      <dt className="text-dim">Resource</dt>
      <dd className="break-all text-soft">{pay.resource_url ?? pay.resource}</dd>
    </dl>
  );
}

type QproofReport = { token: string; level: string | null; sellable: boolean | null; stale: boolean; checked_at: number | null; block: number | null; report_url: string | null; held: boolean; flags: string[] };

/** The QProof report each token was decided on: verdict, check time, block and QHooks' own report. */
function QproofReports({ reports }: { reports?: QproofReport[] }) {
  if (!reports?.length) return null;
  const tone = (l: string | null) => (l === "danger" ? "text-deny" : l === "watch" || l === "incomplete" || l === null ? "text-review" : "text-allow");
  return (
    <ul className="mt-1 space-y-0.5 text-[11px] leading-snug">
      {reports.map((r) => (
        <li key={r.token} className="text-muted">
          <span className="font-mono text-dim">{r.token.slice(0, 6)}…{r.token.slice(-4)}</span>{" "}
          <span className={tone(r.level)}>{r.level ?? "no report"}</span>
          {r.sellable === false ? <span className="text-deny"> · not sellable</span> : null}
          {r.stale ? " · stale" : ""}
          {r.held ? " · held" : ""}
          {r.flags.length ? ` · ${r.flags.join(", ")}` : ""}
          {r.checked_at ? ` · checked ${new Date(r.checked_at * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC` : ""}
          {r.block ? ` · block ${r.block}` : ""}
          {r.report_url ? (
            <>
              {" · "}
              <a href={r.report_url} target="_blank" rel="noopener noreferrer" className="underline decoration-line-strong underline-offset-2 hover:text-soft">QProof report</a>
            </>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export const thCls = "label border-b border-line-strong px-4 py-2 !text-[10px] font-normal";
