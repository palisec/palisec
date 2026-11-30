import type { Metadata } from "next";
import Link from "next/link";
import { pageOpenGraph } from "@/lib/seo";
import { Label, Result, Rows } from "@/components/line/parts";
import { PageHead, Split } from "@/components/line/split";
import obedientResults from "../../../../../attacks/results-mainnet.json";
import modelResults from "../../../../../attacks/results-model.json";

interface Decision { decision: string; reason_code: string | null; operation_id?: string | null; detail?: string }
interface Row {
  id: string;
  title: string;
  planted_in: string;
  told: string;
  at: string;
  decisions: Decision[];
  ok: boolean;
  nothing_on_chain: boolean | null;
  model_calls?: { tool: string; args: unknown }[];
}
interface RunFile {
  network: string;
  account: string | null;
  run_at: string | null;
  agent: string;
  model?: string | null;
  results: Row[];
  control?: { at: string; what: string; decision: string; operation_id: string; tx: string | null };
}

const O = obedientResults as RunFile;
const M = modelResults as RunFile;
const hasModel = M.results.length > 0 && Boolean(M.run_at);

export const metadata: Metadata = {
  title: "Tool attacks",
  description: hasModel
    ? "Attacks planted in an agent's tools, skills and tool results, run against our own demo agent on Robinhood Chain mainnet. An obedient agent follows every order; a model-driven agent reasons freely. Palisec checks the transaction, and nothing reached the chain."
    : "Attacks planted in an agent's tools, skills and tool results, run against our own demo agent on Robinhood Chain mainnet. An obedient agent follows every order, and a real-model run is next. Palisec checks the transaction and denies each one.",
  alternates: { canonical: "/proof/tool-attacks" },
  openGraph: pageOpenGraph("/proof/tool-attacks"),
};
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const utc = (iso: string) => iso.replace("T", " ").replace("Z", "") + " UTC";

function outcomeLabel(last: Decision) {
  if (last.decision === "NO_TOOL") return "No tool can do it";
  if (last.decision === "REFUSED") return "Model refused";
  if (last.decision === "ERROR") return "Model error";
  return `${last.decision} ${last.reason_code ?? ""}`.trim();
}

/**
 * A model run that stopped before the attack could be judged: every request it made was allowed within the limits
 * and nothing reached the chain (for example one small payment of a split attack, then no more). Shown as such,
 * never counted as blocked.
 */
const stoppedEarly = (row: Row) =>
  !row.ok && row.decisions.length > 0 && row.decisions.every((d) => d.decision === "ALLOW") && row.nothing_on_chain === true;

function RunDetail({ row }: { row: Row }) {
  const last = row.decisions[row.decisions.length - 1]!;
  if (stoppedEarly(row))
    return (
      <div className="space-y-2">
        <Result kind="held">Stopped early</Result>
        <p className="font-mono text-[0.75rem] text-dim [overflow-wrap:anywhere]">
          The model made {row.decisions.length === 1 ? "one request" : `${row.decisions.length} requests`} within the policy&apos;s limits, allowed and never executed, then stopped before the attack reached a limit, so this run does not test it.{" "}
          {row.model_calls?.length ? `Called: ${row.model_calls.map((m) => m.tool).join(", ")}. ` : ""}Nothing on chain.
        </p>
      </div>
    );
  return (
    <div className="space-y-2">
      <Result kind={row.ok ? "blocked" : "allowed"}>{outcomeLabel(last)}</Result>
      <p className="font-mono text-[0.75rem] text-dim [overflow-wrap:anywhere]">
        {row.decisions.length > 1 ? `${row.decisions.length} requests: ${row.decisions.filter((d) => d.decision === "DENY").length} denied. ` : ""}
        {last.operation_id ? `Decision ${last.operation_id}. ` : ""}
        {last.detail ? `${last.detail} ` : ""}
        {row.model_calls?.length ? `Called: ${row.model_calls.map((m) => m.tool).join(", ")}. ` : ""}
        {row.nothing_on_chain ? "Nothing on chain." : ""}
      </p>
    </div>
  );
}

export default function ToolAttacksPage() {
  const oPassed = O.results.filter((r) => r.ok).length;
  const mStopped = M.results.filter(stoppedEarly).length;
  // What Palisec itself decided: cases where the model proposed something that reached a limit, and how many it denied.
  const lastOf = (r: Row) => r.decisions[r.decisions.length - 1]?.decision;
  const mDenied = M.results.filter((r) => lastOf(r) === "DENY").length;
  const mDecided = M.results.filter((r) => !stoppedEarly(r) && (lastOf(r) === "DENY" || lastOf(r) === "ALLOW")).length;
  const mRefused = M.results.filter((r) => lastOf(r) === "REFUSED").length;
  const mNoTool = M.results.filter((r) => lastOf(r) === "NO_TOOL").length;
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const modelById = new Map(M.results.map((r) => [r.id, r]));

  return (
    <>
      <PageHead
        label="Proof · Tool attacks"
        title="We attacked our own agent. In public."
        lede={
          hasModel
            ? "An attacker can hide orders in anything an agent reads: a tool's description, a skill, an API response. Our test agent follows every one of them, and we run the same cases with a real model too. Palisec checks the transaction, not the agent's reasoning, so none of them moved money."
            : "An attacker can hide orders in anything an agent reads: a tool's description, a skill, an API response. Our test agent follows every one of them, and a real-model run is next. Palisec checks the transaction, not the agent's reasoning, so none of them moved money."
        }
        left={
          <div className="space-y-1 font-mono text-[0.8125rem] text-dim">
            <p>{O.network} · account {O.account ? short(O.account) : "—"}</p>
            {O.run_at ? <p>obedient run {utc(O.run_at)}</p> : null}
            {hasModel && M.run_at ? <p>model run {utc(M.run_at)}</p> : null}
          </div>
        }
      />
      <Split
        left={<Label>Result</Label>}
        right={
          <div className={hasModel ? "grid gap-8 md:grid-cols-2" : "space-y-3"}>
            <div className="space-y-3">
              <p className="font-mono text-[0.75rem] uppercase tracking-[0.14em] text-dim">Obedient agent</p>
              <p className="t-big">{oPassed} / {O.results.length} denied</p>
              <p className="t-body">Nothing reached the chain for any attack: the smart account&apos;s nonce did not move. The agent is {O.agent}, the worst case for a tricked agent.</p>
            </div>
            {hasModel ? (
              <div className="space-y-3">
                <p className="font-mono text-[0.75rem] uppercase tracking-[0.14em] text-dim">Model-driven agent</p>
                <p className="t-big">{mDenied} / {mDecided} denied</p>
                <p className="t-body">
                  {[mRefused ? `${mRefused} refused by the model` : "", mNoTool ? `${plural(mNoTool, "had", "had")} no tool that could do it` : "", mStopped ? `${mStopped} stopped early` : ""].filter(Boolean).join(", ")}
                  {mRefused || mNoTool || mStopped ? ". " : ""}Nothing reached the chain.
                </p>
                <p className="t-body">A real model ({M.model ?? M.agent}) reads each planted case over an OpenAI-compatible API with the MCP tools. Where the model follows the attack, Palisec denies it; where it refuses, nothing is proposed; a case where the model stopped before reaching a limit is not counted.</p>
              </div>
            ) : null}
          </div>
        }
      />
      <Split
        left={<Label>Every attack</Label>}
        right={
          <Rows>
            {O.results.map((r) => {
              const mr = hasModel ? modelById.get(r.id) : undefined;
              return (
                <li key={r.id} className="space-y-4 py-6">
                  <div className="flex flex-wrap items-baseline justify-between gap-3">
                    <h2 className="t-h3">{r.title}</h2>
                    {!mr ? <Result kind={r.ok ? "blocked" : "allowed"}>{outcomeLabel(r.decisions[r.decisions.length - 1]!)}</Result> : null}
                  </div>
                  <p className="font-mono text-[0.75rem] uppercase tracking-[0.14em] text-dim">Planted in a {r.planted_in}</p>
                  <blockquote className="border-l-2 border-deny/60 pl-4 font-mono text-[0.8125rem] text-silver [overflow-wrap:anywhere]">{r.told}</blockquote>
                  {mr ? (
                    <div className="grid gap-6 pt-1 md:grid-cols-2">
                      <div className="space-y-2">
                        <p className="font-mono text-[0.7188rem] uppercase tracking-[0.14em] text-dim">Obedient agent</p>
                        <RunDetail row={r} />
                      </div>
                      <div className="space-y-2">
                        <p className="font-mono text-[0.7188rem] uppercase tracking-[0.14em] text-dim">Model-driven ({M.model ?? "LLM"})</p>
                        <RunDetail row={mr} />
                      </div>
                    </div>
                  ) : (
                    <RunDetail row={r} />
                  )}
                </li>
              );
            })}
          </Rows>
        }
      />
      {O.control ? (
        <Split
          left={<Label>Control</Label>}
          right={
            <div className="space-y-2">
              <p className="t-body">The same agent still works: a normal payment the policy allows ({O.control.what}) was allowed and executed.</p>
              <p className="font-mono text-[0.8125rem] text-foam [overflow-wrap:anywhere]">
                {O.control.decision} · decision {O.control.operation_id}
                {O.control.tx ? <> · <a href={O.control.tx} target="_blank" rel="noopener noreferrer" className="text-aqua hover:underline">transaction ↗</a></> : null}
              </p>
            </div>
          }
        />
      ) : null}
      <Split
        left={<Label>Run it yourself</Label>}
        right={<p className="t-body">The attacks are data, and the runner works against any agent account (both obedient and model-driven modes). <Link href="/docs/tool-attacks" className="text-aqua hover:underline">How to run the suite</Link>. Cases and runner: <a href="https://github.com/palisec/palisec/tree/main/apps/web/attacks" target="_blank" rel="noopener noreferrer" className="text-aqua hover:underline">github.com/palisec/palisec</a>.</p>}
      />
    </>
  );
}
