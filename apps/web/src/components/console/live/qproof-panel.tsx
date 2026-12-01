"use client";

import Link from "next/link";
import { KV, Mono, Panel, Pill } from "../kit";
import type { LiveOperation } from "./common";
import { useLive } from "./session";

type Report = { token: string; level: string | null; sellable: boolean | null; stale: boolean; checked_at: number | null; block: number | null; report_url: string | null };

/** Token safety for one agent: what QProof said in its latest decisions and how many were denied or held. Hidden while the rule has not decided anything. */
export function QproofPanel({ agentId }: { agentId: string }) {
  const ops = useLive<{ operations: LiveOperation[] }>(`/operations?agent_id=${agentId}&limit=50`);
  const list = ops.data?.operations ?? [];
  const decided = list.filter((o) => o.checks.some((c) => c.id === "token_safety" && c.status !== "skipped" && !c.detail.startsWith("Token safety is off")));
  if (decided.length === 0) return null;
  const count = (code: string) => decided.filter((o) => o.reason_code === code).length;
  const latest = decided.find((o) => (o.checks.find((c) => c.id === "token_safety") as { qproof?: Report[] } | undefined)?.qproof?.length);
  const reports = ((latest?.checks.find((c) => c.id === "token_safety") as { qproof?: Report[] } | undefined)?.qproof ?? []).slice(0, 4);
  const tone = (l: string | null, sellable: boolean | null) => (l === "danger" || sellable === false ? "deny" : l === "clear" || l === "info" ? "allow" : "review");
  return (
    <Panel title="Token safety · QProof" bodyClassName="space-y-3 p-4">
      <KV
        rows={[
          ["Decisions checked", <Mono key="n" className="text-soft">{decided.length} of the last {list.length}</Mono>],
          ["Denied: danger or not sellable", <Mono key="1" className={count("PS_TOKEN_001") ? "text-deny" : "text-soft"}>{count("PS_TOKEN_001")}</Mono>],
          ["No complete, current report", <Mono key="2" className="text-soft">{count("PS_TOKEN_002")}</Mono>],
          ["On watch", <Mono key="3" className="text-soft">{count("PS_TOKEN_003")}</Mono>],
        ]}
      />
      {reports.length ? (
        <ul className="space-y-1.5 text-[12px]">
          {reports.map((r) => (
            <li key={r.token} className="flex flex-wrap items-center gap-2">
              <Mono className="text-soft">{r.token.slice(0, 6)}…{r.token.slice(-4)}</Mono>
              <Pill tone={tone(r.level, r.sellable)}>{r.sellable === false ? "not sellable" : r.level ?? "no report"}</Pill>
              {r.checked_at ? <span className="text-muted">{new Date(r.checked_at * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC · block {r.block ?? "?"}</span> : null}
              {r.report_url ? <a href={r.report_url} target="_blank" rel="noopener noreferrer" className="text-aqua underline underline-offset-4">Report</a> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <Link href="/docs/token-safety" className="text-[12px] text-aqua underline underline-offset-4">How token safety decides</Link>
    </Panel>
  );
}
