"use client";

import Link from "next/link";
import { explorerTx } from "@/lib/networks";
import { Mono, Panel, Pill } from "../kit";
import { usdgText, type LiveOperation, type PaymentInfo } from "./common";
import { useLive } from "./session";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const hostOf = (url?: string) => {
  try {
    return url ? new URL(url).host + new URL(url).pathname : null;
  } catch {
    return null;
  }
};

/** x402 payments for one agent: each payment or refusal, with what it paid for. Hidden until the agent asks to pay. */
export function X402Panel({ agentId }: { agentId: string }) {
  const ops = useLive<{ operations: LiveOperation[] }>(`/operations?agent_id=${agentId}&limit=50`);
  const payments = (ops.data?.operations ?? [])
    .map((o) => ({ o, pay: (o.checks.find((c) => c.id === "payment") as { x402?: PaymentInfo } | undefined)?.x402 }))
    .filter((x): x is { o: LiveOperation; pay: PaymentInfo } => !!x.pay);
  if (payments.length === 0) return null;
  const tone = (d: string) => (d === "ALLOW" ? "allow" : d === "DENY" ? "deny" : "review");
  return (
    <Panel title={`x402 payments · Tender · ${payments.length}`} bodyClassName="space-y-3 p-4">
      <ul className="divide-y divide-line text-[12px]">
        {payments.slice(0, 12).map(({ o, pay }) => {
          const tx = o.transaction_hash ? explorerTx(o.details.chain_id, o.transaction_hash) : null;
          return (
            <li key={o.operation_id} className="space-y-1 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <Pill tone={tone(o.decision)}>{o.decision === "ALLOW" ? (o.transaction_hash ? "paid" : "allowed") : o.decision === "DENY" ? "refused" : "held"}</Pill>
                <Mono className="text-soft">{usdgText(pay.amount_out)}</Mono>
                <span className="text-muted">to</span>
                <Mono className="text-soft">{short(pay.merchant)}</Mono>
                {o.reason_code ? <Mono className="text-muted">{o.reason_code}</Mono> : null}
                {tx ? <a href={tx} target="_blank" rel="noopener noreferrer" className="text-aqua underline underline-offset-4">Settlement</a> : null}
              </div>
              <p className="break-all text-muted">
                {hostOf(pay.resource_url) ?? pay.resource} · fee {usdgText(pay.fee)} · {o.created_at.slice(0, 16).replace("T", " ")} UTC
              </p>
            </li>
          );
        })}
      </ul>
      <Link href="/docs/x402-payments" className="text-[12px] text-aqua underline underline-offset-4">How x402 payments are checked</Link>
    </Panel>
  );
}
