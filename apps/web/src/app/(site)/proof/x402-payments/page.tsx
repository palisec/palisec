import type { Metadata } from "next";
import Link from "next/link";
import { pageOpenGraph } from "@/lib/seo";
import { Label, Result, Rows } from "@/components/line/parts";
import { PageHead, Split } from "@/components/line/split";
import run from "../../../../../proof/x402-mainnet.json";

type Refusal = { at: string; operation_id: string; decision: string; reason_code: string; message: string; signed: boolean };
const R = run as {
  network: string;
  run_at: string;
  account: string;
  agent_signer: string;
  cosigner: string;
  recovery_owner: string;
  merchant: string;
  price_usdg_units: string;
  resource_url: string;
  safe: { at: string; tx: string };
  rule: { max_payment_usd_micros: string; max_fee_usd_micros: string; max_deadline_seconds: number; max_allowance_usd_micros: string; review_above_usd_micros: string };
  approve_over_cap: Omit<Refusal, "signed">;
  approve: { at: string; operation_id: string; decision: string; tx: string };
  refuse_merchant: Refusal;
  refuse_amount: Refusal;
  pay: { at: string; status: number; operation_id: string; decision: string; tx: string; usdg_spent_units: string };
};

export const metadata: Metadata = {
  title: "x402 payments",
  description:
    "A fresh demo Safe on Robinhood Chain mainnet paid Tender's x402 endpoint through tender-swap with Palisec co-signing: an approval over the cap, a merchant off the list and an amount over the maximum were refused and never co-signed.",
  alternates: { canonical: "/proof/x402-payments" },
  openGraph: pageOpenGraph("/proof/x402-payments"),
};

const EXPLORER = "https://robinhoodchain.blockscout.com";
const utc = (iso: string) => iso.replace("T", " ").replace("Z", "") + " UTC";
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const usd = (micros: string) => `$${(Number(micros) / 1e6).toFixed(2)}`;
const usdg = (units: string) => `${(Number(units) / 1e6).toFixed(6).replace(/0+$/, "").replace(/\.$/, "")} USDG`;
const addr = (a: string) => (
  <a href={`${EXPLORER}/address/${a}`} target="_blank" rel="noopener noreferrer" className="text-aqua hover:underline">{short(a)} ↗</a>
);
const tx = (url: string, label = "transaction") => (
  <a href={url} target="_blank" rel="noopener noreferrer" className="text-aqua hover:underline">{label} ↗</a>
);

export default function X402ProofPage() {
  const refused = (r: Refusal) => (
    <>
      {r.message} Palisec {r.signed ? "co-signed" : "co-signed nothing"}, so the Safe would reject the payment signature. Decision {r.operation_id}.
    </>
  );
  const steps = [
    {
      title: "A Safe with payments on",
      result: <Result kind="allowed">Policy active</Result>,
      body: (
        <>
          A fresh Safe {addr(R.account)} with three owners (the agent&apos;s key {addr(R.agent_signer)}, Palisec&apos;s co-signer {addr(R.cosigner)}, a recovery key), two
          signatures needed. Its policy turns x402 payments on for USDG through Tender only, to one merchant (Tender&apos;s own paid endpoint, {addr(R.merchant)}), at most{" "}
          {usd(R.rule.max_payment_usd_micros)} a payment, a fee of at most {usd(R.rule.max_fee_usd_micros)}, signatures valid for at most {R.rule.max_deadline_seconds}s, and
          at most {usd(R.rule.max_allowance_usd_micros)} approved to Permit2. {tx(R.safe.tx, "Safe created")}
        </>
      ),
    },
    {
      title: "An approval over the cap is refused",
      result: <Result kind="blocked">{`${R.approve_over_cap.decision} ${R.approve_over_cap.reason_code}`}</Result>,
      body: (
        <>
          The agent asked to approve $5 of USDG to Permit2. {R.approve_over_cap.message} Nothing was signed. Decision {R.approve_over_cap.operation_id}.
        </>
      ),
    },
    {
      title: "The capped approval goes through",
      result: <Result kind="allowed">{`${R.approve.decision}, executed`}</Result>,
      body: (
        <>
          0.99 USDG approved to Permit2, under the cap even with USDG a little above $1. Palisec co-signed this one transaction and it ran through the account&apos;s
          bundler. Decision {R.approve.operation_id}. {tx(R.approve.tx, "approval transaction")}
        </>
      ),
    },
    {
      title: "A merchant off the list is refused",
      result: <Result kind="blocked">{`${R.refuse_merchant.decision} ${R.refuse_merchant.reason_code}`}</Result>,
      body: <>The same {usdg(R.price_usdg_units)} payment, made out to 0x…dEaD instead of the listed merchant. {refused(R.refuse_merchant)}</>,
    },
    {
      title: "An amount over the maximum is refused",
      result: <Result kind="blocked">{`${R.refuse_amount.decision} ${R.refuse_amount.reason_code}`}</Result>,
      body: <>0.10 USDG to the listed merchant, above the {usd(R.rule.max_payment_usd_micros)} per-payment maximum. {refused(R.refuse_amount)}</>,
    },
    {
      title: "A paid request settles through Tender",
      result: <Result kind="allowed">{`HTTP ${R.pay.status}, settled`}</Result>,
      body: (
        <>
          {R.resource_url} answered 402 with a tender-swap price of {usdg(R.price_usdg_units)}. Tender quoted its fee, Palisec checked the permit and co-signed the
          SafeMessage, the agent&apos;s key signed it too, and the request went again with the payment. Tender&apos;s facilitator checked the Safe&apos;s signature
          through ERC-1271 and settled it on chain. The Safe paid {usdg(R.pay.usdg_spent_units)}, price and fee. Decision {R.pay.operation_id}.{" "}
          {tx(R.pay.tx, "settlement transaction")}
        </>
      ),
    },
  ];
  return (
    <>
      <PageHead
        label="Proof · x402 payments"
        title="An agent paid for an API, inside its rules."
        lede="A Palisec agent pays x402 APIs from its Safe through Tender's tender-swap scheme. The payment is a Permit2 signature the Safe only honours with Palisec's co-signature, so every payment passes the account's policy first. Run end to end on a fresh demo account."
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
            <p className="t-big">One paid, three refused</p>
            <p className="t-body">
              An approval over the cap (PS_PAY_008), a merchant off the list (PS_PAY_004) and an amount over the maximum (PS_PAY_007) were refused and never co-signed.
              The capped approval and one {usdg(R.price_usdg_units)} payment to Tender&apos;s paid endpoint went through. Only demo accounts are used.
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
            The rule and the SDK helpers: <Link href="/docs/x402-payments" className="text-aqua hover:underline">x402 payments</Link>. Runner:{" "}
            <a href="https://github.com/palisec/palisec/blob/main/apps/web/scripts/proof-x402.mjs" target="_blank" rel="noopener noreferrer" className="text-aqua hover:underline">github.com/palisec/palisec</a>.
          </p>
        }
      />
    </>
  );
}
