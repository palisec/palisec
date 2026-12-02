import type { Metadata } from "next";
import Link from "next/link";
import { pageOpenGraph } from "@/lib/seo";
import { Label, Result, Rows } from "@/components/line/parts";
import { PageHead, Split } from "@/components/line/split";
import run from "../../../../../proof/holder-votes-mainnet.json";

type Vote = { address: string; http: number; weight: string | null; reason_code: string | null; message: string | null };
const R = run as {
  network: string;
  run_at: string;
  slug: string;
  account: string;
  cosigner: string;
  token: { address: string; tx: string; block: string };
  safe: { tx: string; tokens_tx: string };
  policy: { version: number; daily_sell_cap: string; locked_until: string; venue: string };
  mandate: { voting_seconds: number; envelope_max_daily_sell: string; voterA: string; voterB: string; voterA_tx: string; voterB_tx: string };
  loosen: { at: string; reason_code: string; message: string; refusal_id: string; policy_version: number; daily_sell_cap_after: string; safe_nonce_before: string; safe_nonce_after: string };
  sell_before: { at: string; decision: string };
  tighten: { at: string; proposal_id: string; number: number; snapshot_block: string; closes_at: string };
  buyin: { at: string; late: string; late_tx: string; voterB_more_tx: string; block: string; voterB_balance_now: string };
  votes: { voterA: Vote; voterB: Vote; late: Vote };
  close: { state: string; applied: string; policy_version: number; tally: { for: string; cast: string; quorum: string }; daily_sell_cap_after: string };
  sell_after: { at: string; operation_id: string; decision: string; reason_code: string; message: string; safe_nonce_before: string; safe_nonce_after: string };
  recount: string[];
};

export const metadata: Metadata = {
  title: "Holder votes",
  description:
    "On Robinhood Chain mainnet, a holder vote to raise a locked treasury guard's daily sell cap was refused when proposed, tokens moved in after a vote opened did not count, and a vote to lower the cap applied at once.",
  alternates: { canonical: "/proof/holder-votes" },
  openGraph: pageOpenGraph("/proof/holder-votes"),
};

const EXPLORER = "https://robinhoodchain.blockscout.com";
const utc = (iso: string) => iso.replace("T", " ").replace(/\.\d+Z$/, "Z").replace("Z", "") + " UTC";
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const hv = (units: string) => `${(Number(BigInt(units) / 10n ** 14n) / 1e4).toLocaleString("en-US", { maximumFractionDigits: 4 })} HVDEMO`;
const addr = (a: string) => (
  <a href={`${EXPLORER}/address/${a}`} target="_blank" rel="noopener noreferrer" className="text-aqua hover:underline">{short(a)} ↗</a>
);
const tx = (url: string, label = "transaction") => (
  <a href={url} target="_blank" rel="noopener noreferrer" className="text-aqua hover:underline">{label} ↗</a>
);

export default function HolderVotesProofPage() {
  const steps = [
    {
      title: "A treasury guard, locked",
      result: <Result kind="allowed">{`Policy v${R.policy.version}`}</Result>,
      body: (
        <>
          A demo token, HVDEMO {addr(R.token.address)} (fixed supply, no owner; source{" "}
          <a href={`${EXPLORER}/address/${R.token.address}?tab=contract`} target="_blank" rel="noopener noreferrer" className="text-aqua hover:underline">verified on Blockscout ↗</a>, a partial match
          because the build carries no metadata hash, and{" "}
          <a href="https://github.com/palisec/palisec/blob/main/apps/web/scripts/demo-token/HolderVoteDemoToken.sol" target="_blank" rel="noopener noreferrer" className="text-aqua hover:underline">in the Palisec repository ↗</a>), and a fresh Safe {addr(R.account)} with three owners (the
          agent&apos;s key, Palisec&apos;s co-signer {addr(R.cosigner)}, the demo owner), two signatures needed, holding 10,000 HVDEMO. Its treasury guard lets it
          sell at most {hv(R.policy.daily_sell_cap)} a day, through one venue {addr(R.policy.venue)}, and is locked until {utc(R.policy.locked_until)}.{" "}
          {tx(R.token.tx, "token deployed")} · {tx(R.safe.tx, "Safe created")} · {tx(R.safe.tokens_tx, "tokens in")}
        </>
      ),
    },
    {
      title: "Holders get a vote",
      result: <Result kind="allowed">Mandate open</Result>,
      body: (
        <>
          A holder mandate on HVDEMO itself: {Math.round(R.mandate.voting_seconds / 60)}-minute votes, quorum 1,000, passes above 50%. Its envelope lets a vote set the cap
          up to {hv(R.mandate.envelope_max_daily_sell)}, so only the lock stands in the way of a raise. Voter A {addr(R.mandate.voterA)} holds 6,000 and voter B{" "}
          {addr(R.mandate.voterB)} 4,000. {tx(R.mandate.voterA_tx, "A's tokens")} · {tx(R.mandate.voterB_tx, "B's tokens")} ·{" "}
          <Link href={`/m/${R.slug}`} className="text-aqua hover:underline">the mandate&apos;s public page</Link>
        </>
      ),
    },
    {
      title: "Raising the cap is refused when proposed",
      result: <Result kind="blocked">{`Refused ${R.loosen.reason_code}`}</Result>,
      body: (
        <>
          Voter A signed a proposal to raise the cap to 5,000 HVDEMO. Palisec refused it on the spot: {R.loosen.message} It never opened, so no snapshot was taken and
          nobody could vote on it. The signed refusal is recorded: {R.loosen.refusal_id}. The policy stayed at v{R.loosen.policy_version} with the cap at{" "}
          {hv(R.loosen.daily_sell_cap_after)}, and the Safe&apos;s nonce stayed at {R.loosen.safe_nonce_after}: nothing was co-signed.
        </>
      ),
    },
    {
      title: "Lowering the cap opens, with a snapshot",
      result: <Result kind="allowed">{`Proposal #${R.tighten.number} open`}</Result>,
      body: (
        <>
          Voter A proposed lowering the cap to 500 HVDEMO. It opened at snapshot block {R.tighten.snapshot_block}: from now on, voting weight is the balance at that
          block. Just before, a sell of 800 HVDEMO to the venue was {R.sell_before.decision === "ALLOW" ? "allowed" : R.sell_before.decision} (a dry run: nothing reserved or signed).
          Proposal {R.tighten.proposal_id}.
        </>
      ),
    },
    {
      title: "Tokens moved in after it opened do not count",
      result: <Result kind="blocked">{`Late wallet ${R.votes.late.reason_code}`}</Result>,
      body: (
        <>
          At block {R.buyin.block}, after the snapshot, a new wallet {addr(R.buyin.late)} bought in 3,000 HVDEMO and voter B received 2,000 more, now holding{" "}
          {hv(R.buyin.voterB_balance_now)}. {tx(R.buyin.late_tx, "new wallet's tokens")} · {tx(R.buyin.voterB_more_tx, "B's extra tokens")}. Voter A voted for with{" "}
          {hv(R.votes.voterA.weight ?? "0")}; voter B voted for with {hv(R.votes.voterB.weight ?? "0")}, the snapshot balance, not today&apos;s. The new wallet&apos;s vote
          was refused: {R.votes.late.message}
        </>
      ),
    },
    {
      title: "The lower cap applies at once",
      result: <Result kind="allowed">{`Passed, applied at once (v${R.close.policy_version})`}</Result>,
      body: (
        <>
          The vote closed with {hv(R.close.tally.for)} for out of {hv(R.close.tally.cast)} cast, over the quorum. Lowering the cap is a tightening, so it took effect when
          the vote closed, with no delay: the cap is now {hv(R.close.daily_sell_cap_after)}. The same sell of 800 HVDEMO was then {R.sell_after.decision}{" "}
          {R.sell_after.reason_code}: {R.sell_after.message} Decision {R.sell_after.operation_id}; the Safe&apos;s nonce stayed at {R.sell_after.safe_nonce_after}, nothing was co-signed.
        </>
      ),
    },
    {
      title: "Anyone can recount it",
      result: <Result kind="allowed">Recounted</Result>,
      body: (
        <>
          The vote file is public. The recount script checks every signature and rebuilds the balances at the snapshot block from HVDEMO&apos;s Transfer logs on a
          public RPC, without trusting Palisec: {R.recount.join(" · ")}
        </>
      ),
    },
  ];
  return (
    <>
      <PageHead
        label="Proof · Holder votes"
        title="Holders can tighten a locked treasury. Never loosen it."
        lede="Token holders vote on an agent's limits through a holder mandate. When a project locks its treasury guard, no vote can loosen it: such a proposal is refused the moment it is made. Voting weight is fixed when a proposal opens, and a vote that tightens the guard applies at once. Run end to end on a fresh demo account and a demo token."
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
            <p className="t-big">Refused, snapshotted, tightened</p>
            <p className="t-body">
              A raise of the locked daily sell cap was refused when proposed ({R.loosen.reason_code}) and never opened. A wallet that bought in after the vote opened could not
              vote ({R.votes.late.reason_code}), and extra tokens did not add weight. The lower cap passed and applied at once, and a sell it no longer allows was denied
              ({R.sell_after.reason_code}). Only demo accounts and a demo token are used.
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
            How votes and the lock fit together: <Link href="/docs/mandates#locked-guard" className="text-aqua hover:underline">holder mandates</Link> and the{" "}
            <Link href="/docs/treasury-guard#lock" className="text-aqua hover:underline">treasury guard</Link>. Runner and demo token:{" "}
            <a href="https://github.com/palisec/palisec/blob/main/apps/web/scripts/proof-holder-votes.mjs" target="_blank" rel="noopener noreferrer" className="text-aqua hover:underline">github.com/palisec/palisec</a>.
          </p>
        }
      />
    </>
  );
}
