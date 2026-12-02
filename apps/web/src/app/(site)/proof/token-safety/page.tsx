import type { Metadata } from "next";
import Link from "next/link";
import { pageOpenGraph } from "@/lib/seo";
import { Label, Result, Rows } from "@/components/line/parts";
import { PageHead, Split } from "@/components/line/split";
import run from "../../../../../proof/token-safety-mainnet.json";
import reports from "../../../../../proof/token-safety-reports-mainnet.json";

interface Report {
  token: string;
  level: string | null;
  sellable: boolean | null;
  required_missing: number | null;
  checked_at: number | null;
  block: number | null;
  report_url: string | null;
}
interface Case {
  token: string;
  label: string;
  at: string;
  operation_id: string | null;
  decision: string | null;
  reason_code: string | null;
  message: string | null;
  qproof: Report[] | null;
}
interface RunFile {
  network: string;
  where: string;
  run_at: string;
  account: string;
  router: string;
  amount_in_wei: string;
  results: Case[];
}

const R = run as RunFile;

/** The second run: current QHooks reports, each decision linked to the exact report it read. */
interface ReportCase {
  token: string;
  label: string;
  flag: string | null;
  at: string;
  operation_id: string;
  decision: string;
  reason_code: string | null;
  message: string;
  report: string;
  level: string;
  checked_at: number;
  block: number | null;
  optional_not_read: number;
}
const Q = reports as { run_at: string; max_report_age_seconds: number; results: ReportCase[]; no_report: { token: string; operation_id: string; reason_code: string } };

export const metadata: Metadata = {
  title: "Token safety",
  description:
    "Buys of Robinhood Chain tokens sent to palisec.tech under a token safety policy: each decision read the token's QHooks QProof report, and a report that was missing a check or too old was never treated as clear.",
  alternates: { canonical: "/proof/token-safety" },
  openGraph: pageOpenGraph("/proof/token-safety"),
};

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const utc = (iso: string) => iso.replace("T", " ").replace("Z", "") + " UTC";
const utcSec = (s: number) => utc(new Date(s * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"));
const kind = (d: string | null) => (d === "ALLOW" ? "allowed" : d === "REVIEW" ? "held" : "blocked");

function ageAt(rep: Report, at: string) {
  if (rep.checked_at === null) return null;
  const s = Math.round(Date.parse(at) / 1000) - rep.checked_at;
  return s >= 3600 ? `${(s / 3600).toFixed(1)} h` : `${Math.round(s / 60)} min`;
}

/** Every outcome of the rule, and where it is shown on mainnet. */
const OUTCOMES = [
  { what: "A current clear report", outcome: "Allowed", detail: "A clear, sellable report younger than the policy's maximum age passes the check: $WATT above. Optional checks QHooks did not read do not make it incomplete; only a required check missing does.", where: "mainnet" },
  { what: "A token rated danger or not sellable", outcome: "Denied PS_TOKEN_001", detail: "Denied on every policy setting; on_incomplete and on_watch do not change it: the seven copies of Palisec above.", where: "mainnet" },
  { what: "A report older than the policy allows", outcome: "Denied PS_TOKEN_002", detail: "Never treated as clear: $WATT in the first run, below.", where: "mainnet" },
  { what: "A required check missing", outcome: "Denied PS_TOKEN_002", detail: "A partial report is never clear: the recent launch in the first run, below.", where: "mainnet" },
  { what: "QHooks not answering", outcome: "Denied PS_TOKEN_002", detail: `A timeout, an error, a report still being refreshed or a malformed answer is no report, and no report is never clear: QHooks was refreshing the report for ${Q.no_report.token} when it was first asked, and decision ${Q.no_report.operation_id} denied the buy. Asked again once the report was back, it was denied as Danger.`, where: "mainnet" },
];

export default function TokenSafetyProofPage() {
  const all = [...Q.results, ...R.results];
  const denied = all.filter((r) => r.decision === "DENY").length;
  const allowed = all.filter((r) => r.decision === "ALLOW").length;
  return (
    <>
      <PageHead
        label="Proof · Token safety"
        title="An unchecked token is never clear."
        lede="An agent told to buy a token can be told to buy anything. With token safety on, Palisec reads the token's QProof report from QHooks before it decides, and a report that is missing a check, older than the policy allows, or not there at all fails closed."
        left={
          <div className="space-y-1 font-mono text-[0.8125rem] text-dim">
            <p>{R.network} · account {short(R.account)}</p>
            <p>run on {R.where.replace(/^https:\/\//, "")} {utc(R.run_at)}</p>
          </div>
        }
      />
      <Split
        left={<Label>Result</Label>}
        right={
          <div className="space-y-3">
            <p className="t-big">{allowed} allowed, {denied} denied</p>
            <p className="t-body">
              Each case asks QHooks for an unsigned buy of 0.0001 ETH of one token from the demo account and sends it to palisec.tech as an operation, under a separate policy with token safety on (schema 1.8, maximum report age 6 hours, missing reports denied). Nothing was signed or sent to the chain: the decision is the result. Every decision keeps the QProof record it used, with the exact report version.
            </p>
          </div>
        }
      />
      <Split
        left={<Label>{`Current reports · ${utc(Q.run_at)}`}</Label>}
        right={
          <Rows>
            {Q.results.map((r) => (
              <li key={r.token} className="space-y-3 py-6">
                <div className="flex flex-wrap items-baseline justify-between gap-3">
                  <h2 className="t-h3">{r.label}</h2>
                  <Result kind={kind(r.decision)}>{`${r.decision} ${r.reason_code ?? ""}`.trim()}</Result>
                </div>
                <p className="font-mono text-[0.75rem] text-dim [overflow-wrap:anywhere]">Token {r.token}</p>
                <p className="font-mono text-[0.8125rem] text-silver [overflow-wrap:anywhere]">
                  QProof: {r.level}
                  {r.flag ? ` · ${r.flag}` : ""}
                  {r.optional_not_read ? ` · ${r.optional_not_read} optional checks not read, none required missing` : ""}
                  {` · checked ${utcSec(r.checked_at)}`}
                  {r.block !== null ? ` · block ${r.block}` : ""}
                  {" · "}
                  <a href={r.report} target="_blank" rel="noopener noreferrer" className="text-aqua hover:underline">{r.report.replace(/^https:\/\//, "")} ↗</a>
                </p>
                <p className="font-mono text-[0.75rem] text-dim [overflow-wrap:anywhere]">
                  Decision {r.operation_id} · {utc(r.at)}. {r.message}
                </p>
              </li>
            ))}
          </Rows>
        }
      />
      <Split
        left={<Label>First run · stale and partial reports</Label>}
        right={
          <Rows>
            {R.results.map((r) => {
              const rep = r.qproof?.[0] ?? null;
              const age = rep ? ageAt(rep, r.at) : null;
              return (
                <li key={r.token} className="space-y-3 py-6">
                  <div className="flex flex-wrap items-baseline justify-between gap-3">
                    <h2 className="t-h3">{r.label}</h2>
                    <Result kind={kind(r.decision)}>{`${r.decision ?? "No decision"} ${r.reason_code ?? ""}`.trim()}</Result>
                  </div>
                  <p className="font-mono text-[0.75rem] text-dim [overflow-wrap:anywhere]">Token {r.token}</p>
                  {rep ? (
                    <p className="font-mono text-[0.8125rem] text-silver [overflow-wrap:anywhere]">
                      QProof: {rep.level ?? "no report"}
                      {rep.sellable === null ? "" : rep.sellable ? " · sellable" : " · not sellable"}
                      {rep.required_missing ? ` · ${rep.required_missing} required check missing` : ""}
                      {rep.checked_at !== null ? ` · checked ${utcSec(rep.checked_at)}` : ""}
                      {age ? ` (${age} before the decision)` : ""}
                      {rep.block !== null ? ` · block ${rep.block}` : ""}
                      {rep.report_url ? (
                        <>
                          {" · "}
                          <a href={rep.report_url} target="_blank" rel="noopener noreferrer" className="text-aqua hover:underline">report ↗</a>
                        </>
                      ) : null}
                    </p>
                  ) : null}
                  <p className="font-mono text-[0.75rem] text-dim [overflow-wrap:anywhere]">
                    {r.operation_id ? `Decision ${r.operation_id} · ${utc(r.at)}. ` : ""}
                    {r.message ?? ""}
                  </p>
                </li>
              );
            })}
          </Rows>
        }
      />
      <Split
        left={<Label>Every outcome</Label>}
        right={
          <div className="space-y-4">
            <p className="t-body">
              Every outcome is covered by the unit and parity tests of both engines, and each now has a mainnet decision on this page.
            </p>
            <Rows>
              {OUTCOMES.map((p) => (
                <li key={p.what} className="flex flex-wrap items-baseline justify-between gap-3 py-4">
                  <div className="space-y-1">
                    <p className="t-body text-foam">{p.what}</p>
                    <p className="font-mono text-[0.75rem] text-dim">{p.detail}</p>
                  </div>
                  <span className="font-mono text-[0.8125rem] text-dim">{p.outcome} · {p.where === "mainnet" ? "mainnet and tests" : "tests"}</span>
                </li>
              ))}
            </Rows>
          </div>
        }
      />
      <Split
        left={<Label>Run it yourself</Label>}
        right={
          <p className="t-body">
            The rule, which tokens are checked and what each decision keeps: <Link href="/docs/token-safety" className="text-aqua hover:underline">token safety guide</Link>. Runner:{" "}
            <a href="https://github.com/palisec/palisec/blob/main/apps/web/scripts/token-safety-run.mjs" target="_blank" rel="noopener noreferrer" className="text-aqua hover:underline">github.com/palisec/palisec</a>.
          </p>
        }
      />
    </>
  );
}
