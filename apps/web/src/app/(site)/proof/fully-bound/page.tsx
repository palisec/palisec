import type { Metadata } from "next";
import Link from "next/link";
import { pageOpenGraph } from "@/lib/seo";
import { Label, Result, Rows } from "@/components/line/parts";
import { PageHead, Split } from "@/components/line/split";
import run from "../../../../../proof/fully-bound-mainnet.json";

const R = run as {
  network: string;
  run_at: string;
  account: string;
  recovery_owner: string;
  agent_signer: string;
  cosigner: string;
  locked_until: number;
  safe: { at: string; tx: string };
  before: { at: string; state: string; explanation: string };
  bad: { at: string; timelock: string; deploy_tx: string; operation_id: string; decision: string; reason_code: string; message: string; signed: boolean };
  timelock: { at: string; address: string; delay_seconds: number; deploy_tx: string };
  swap: { at: string; operation_id: string; decision: string; tx: string; owners: string[]; status_after: string };
  after: { at: string; state: string; explanation: string };
  gas_spent_eth: string;
};

export const metadata: Metadata = {
  title: "Fully bound",
  description:
    "A fresh demo account on Robinhood Chain mainnet made fully bound from the console's flow: a timelock with an admin left set was refused, a checked timelock replaced the recovery key, and the public page turned to Fully bound.",
  alternates: { canonical: "/proof/fully-bound" },
  openGraph: pageOpenGraph("/proof/fully-bound"),
};

const EXPLORER = "https://robinhoodchain.blockscout.com";
const utc = (iso: string) => iso.replace("T", " ").replace("Z", "") + " UTC";
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const addr = (a: string) => (
  <a href={`${EXPLORER}/address/${a}`} target="_blank" rel="noopener noreferrer" className="text-aqua hover:underline">{short(a)} ↗</a>
);
const tx = (url: string, label = "transaction") => (
  <a href={url} target="_blank" rel="noopener noreferrer" className="text-aqua hover:underline">{label} ↗</a>
);
const days = (s: number) => `${(s / 86400).toFixed(1)} days`;

export default function FullyBoundProofPage() {
  const steps = [
    {
      title: "Before: the team could bypass the rules",
      result: <Result kind="blocked">Team key can bypass</Result>,
      body: (
        <>
          A fresh Safe {addr(R.account)} with three owners (the agent&apos;s key, Palisec&apos;s co-signer, a recovery key), two signatures needed, and a treasury
          guard locked until {utc(new Date(R.locked_until * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"))}. Its public page warned: {R.before.explanation} {tx(R.safe.tx, "Safe created")}
        </>
      ),
    },
    {
      title: "A timelock with an admin left set is refused",
      result: <Result kind="blocked">{`${R.bad.decision} ${R.bad.reason_code}`}</Result>,
      body: (
        <>
          The recovery key deployed a TimelockController {addr(R.bad.timelock)} that kept itself as admin, then asked Palisec to co-sign the swap to it. Both
          engines read the timelock&apos;s deployment and refused: {R.bad.message} Palisec signed nothing. Decision {R.bad.operation_id}. {tx(R.bad.deploy_tx, "timelock deployed")}
        </>
      ),
    },
    {
      title: "A checked timelock is deployed",
      result: <Result kind="allowed">Deployed</Result>,
      body: (
        <>
          OpenZeppelin TimelockController 4.9.6 at {addr(R.timelock.address)}: a {days(R.timelock.delay_seconds)} minimum delay (the time left on the lock plus 7 days),
          the recovery key as only proposer and canceller, anyone as executor, no admin. {tx(R.timelock.deploy_tx, "timelock deployed")}
        </>
      ),
    },
    {
      title: "The recovery key is replaced by the timelock",
      result: <Result kind="allowed">{`${R.swap.decision}, executed`}</Result>,
      body: (
        <>
          Both engines checked the code, the delay, the admin role, the proposer, canceller and executor, and allowed swapOwner. Palisec co-signed that one Safe
          transaction, the recovery key signed and sent it. Decision {R.swap.operation_id}. Owners now: {R.swap.owners.map((o, i) => <span key={o}>{i ? ", " : ""}{addr(o)}</span>)}. {tx(R.swap.tx, "swap transaction")}
        </>
      ),
    },
    {
      title: "After: fully bound",
      result: <Result kind="allowed">Fully bound</Result>,
      body: (
        <>
          {R.after.explanation} <Link href={`/r/${R.account}`} className="text-aqua hover:underline">The account&apos;s public page</Link>.
        </>
      ),
    },
  ];
  return (
    <>
      <PageHead
        label="Proof · Fully bound"
        title="A team bound itself, in public."
        lede="An agent's key and a recovery key together can sign without Palisec. Make it fully bound replaces the recovery key with a timelock whose delay outlasts the treasury lock, so any attempt to get around the rules is public on chain long before it can run. This is the console's flow, run end to end on a fresh demo account."
        left={
          <div className="space-y-1 font-mono text-[0.8125rem] text-dim">
            <p>{R.network} · account {short(R.account)}</p>
            <p>run on palisec.tech {utc(R.run_at)}</p>
          </div>
        }
      />
      <Split
        left={<Label>Result</Label>}
        right={
          <div className="space-y-3">
            <p className="t-big">Refused, then bound</p>
            <p className="t-body">
              A timelock that leaves an admin set was refused (PS_SAFE_004) and never co-signed; a checked timelock replaced the recovery key, and the public page
              turned to Fully bound. Gas for the whole run: {Number(R.gas_spent_eth).toFixed(6)} ETH, paid by the demo recovery key. Only demo accounts are used.
            </p>
          </div>
        }
      />
      <Split
        left={<Label>Every step</Label>}
        right={
          <Rows>
            {steps.map((s) => (
              <li key={s.title} className="space-y-3 py-6">
                <div className="flex flex-wrap items-baseline justify-between gap-3">
                  <h2 className="t-h3">{s.title}</h2>
                  {s.result}
                </div>
                <p className="font-mono text-[0.8125rem] text-silver [overflow-wrap:anywhere]">{s.body}</p>
              </li>
            ))}
          </Rows>
        }
      />
      <Split
        left={<Label>Run it yourself</Label>}
        right={
          <p className="t-body">
            In the console: Smart accounts → Make it fully bound. The checks and the manual steps: <Link href="/docs/treasury-guard#fully-bound" className="text-aqua hover:underline">making it fully bound</Link>. Runner:{" "}
            <a href="https://github.com/palisec/palisec/blob/main/apps/web/scripts/proof-fully-bound.mjs" target="_blank" rel="noopener noreferrer" className="text-aqua hover:underline">github.com/palisec/palisec</a>.
          </p>
        }
      />
    </>
  );
}
