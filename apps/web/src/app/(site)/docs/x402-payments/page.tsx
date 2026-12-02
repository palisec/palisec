import type { Metadata } from "next";
import Link from "next/link";
import { pageOpenGraph } from "@/lib/seo";
import { CodeBlock } from "@/components/copy-button";
import { DocArticle } from "@/components/doc";

export const metadata: Metadata = {
  title: "x402 payments",
  description:
    "A Palisec agent pays x402 APIs from its Safe through Tender's tender-swap scheme. Every payment is a Permit2 signature the Safe only gives with Palisec's co-signature, after the payment passes the policy and the spending limits.",
  alternates: { canonical: "/docs/x402-payments" },
  openGraph: pageOpenGraph("/docs/x402-payments"),
};

const RULE = `"schema_version": "1.9",
"x402_payments": {
  "enabled": true,
  "rail": "tender",                               // Tender's tender-swap scheme on Robinhood Chain
  "tokens": ["0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"],  // what it pays with (USDG: no Tender fee)
  "merchants": ["0x…payTo"],                      // the APIs it may pay; [] allows any merchant
  "max_payment_usd_micros": "1000000",            // $1 a payment, fee included
  "review_above_usd_micros": "500000",            // a person signs from $0.50 ("0": every payment)
  "max_fee_usd_micros": "100000",                 // Tender's fee, in USDG
  "max_deadline_seconds": 300,                    // how long one payment signature may stay valid
  "max_allowance_usd_micros": "30000000"          // the most left approved to Permit2, per token
}`;

const TS = `import { privateKeyToAccount } from "viem/accounts";
import { createPalisec } from "@palisec/sdk";
import { payX402 } from "@palisec/sdk/x402";

const palisec = createPalisec({ apiKey: process.env.PALISEC_API_KEY! });
const agent = privateKeyToAccount(process.env.AGENT_KEY as \`0x\${string}\`);   // an owner of the Safe

const { response, operation, transactionHash } = await payX402(
  { palisec, signer: agent, account: "0x…yourSafe" },
  "https://facilitator.paywithtender.com/api/gas",
);
// A refusal throws PalisecDeniedError: Palisec signed nothing, nothing was paid.`;

const PY = `from eth_account import Account
from palisec import Palisec
from palisec.x402 import pay_x402

acct = Account.from_key(agent_key)
sign = lambda td: acct.sign_typed_data(full_message=td).signature.hex()
async with Palisec(api_key) as palisec:
    r = await pay_x402(palisec, "https://facilitator.paywithtender.com/api/gas",
                       account=safe, signer=acct.address, sign_typed_data=sign)`;

const APPROVE = `import { permit2ApprovalData, TENDER } from "@palisec/sdk/x402";

// Once per token, and again when it runs low. Allowed up to max_allowance_usd_micros; never unlimited.
await palisec.executeWithSmartAccount(agent, { to: TENDER.usdg, data: permit2ApprovalData(25_000_000n) });`;

export default function X402DocsPage() {
  return (
    <DocArticle
      title="x402 payments"
      lede="An agent that pays for APIs needs the same limits as an agent that trades. A Palisec account pays x402 APIs through Tender with a signature only the account can give, and the account only gives it when Palisec co-signs, after the payment passes the policy."
      maturity="service"
      compat="Policy schema 1.9 · Robinhood Chain 4663 · Tender tender-swap · TypeScript and Python SDKs"
    >
      <h2 id="how">How a payment is checked</h2>
      <p>
        An x402 API answers <code>402</code> with what it wants: a price in USDG, the merchant (<code>payTo</code>) and the resource. A Palisec
        account is a Safe, so it pays through Tender&apos;s <code>tender-swap</code> scheme, which takes smart-account signatures: the account
        signs a Permit2 witness transfer to Tender&apos;s settlement contract that fixes the merchant, the amount, the fee and the resource.
        Before settling, Tender&apos;s facilitator asks the Safe&apos;s own <code>isValidSignature</code>, and Permit2 asks it again on chain.
      </p>
      <p>
        The Safe accepts that signature only with two of its owners: the agent&apos;s key and Palisec&apos;s co-signer. So the agent sends the payment
        to Palisec first (<code>POST /v1/payments/x402</code>). Palisec checks that what is signed is what the API asked for, both policy engines
        decide it, and only on ALLOW does Palisec sign the Safe&apos;s message for that exact Permit2 digest. There is no hook into Tender: the account
        itself enforces the decision.
      </p>

      <h2 id="rule">The rule</h2>
      <CodeBlock code={RULE} />
      <ul>
        <li><strong>Off by default.</strong> Without the section, or with it switched off, a payment is denied (<code>PS_PAY_001</code>). Turning it on, or widening it, is a loosening: it waits the loosening delay, and a locked treasury guard holds it to its lock.</li>
        <li><strong>Settlement contract (<code>PS_PAY_002</code>):</strong> the permit&apos;s spender must be Tender&apos;s settlement contract <code>0x7A93fE8C092b1929d6FFe5085b3619B9071b97C4</code>, through the canonical Permit2 <code>0x000000000022D473030F116dDEE9F6B43aC78BA3</code>. With payments on, any other call to Permit2 is refused, so nothing can move through Permit2 without a co-signed payment.</li>
        <li><strong>Token (<code>PS_PAY_003</code>):</strong> the permit&apos;s token is the token the agent says it pays with, and one the policy lists.</li>
        <li><strong>Merchant (<code>PS_PAY_004</code>):</strong> the merchant is on the list, when the list is not empty. The policy&apos;s denylist and imported deny lists apply to it too.</li>
        <li><strong>Fee (<code>PS_PAY_005</code>) and deadline (<code>PS_PAY_006</code>):</strong> Tender&apos;s fee is within the maximum, and the signature is valid for at most <code>max_deadline_seconds</code>.</li>
        <li><strong>Amount (<code>PS_PAY_007</code>):</strong> the most the signature lets leave the account, fee included, priced in USD from the checked price feed (no price: <code>PS_PRICE_001</code>), is at most <code>max_payment_usd_micros</code>. From <code>review_above_usd_micros</code> a person signs first (<code>PS_HUMAN_001</code>).</li>
        <li><strong>The account&apos;s limits:</strong> the payment counts in the hourly budget, the token spend cap and the human approval threshold like any other spend, and the loss limit, the account&apos;s stop and the treasury guard apply. Paying with the treasury&apos;s project token is refused.</li>
      </ul>

      <h2 id="approval">The Permit2 approval</h2>
      <p>
        Permit2 needs a one-time ERC-20 approval of the token the account pays with. With payments on, the policy allows exactly that approval,
        to Permit2, up to <code>max_allowance_usd_micros</code> priced in USD; an unlimited approval or one above the cap is refused
        (<code>PS_PAY_008</code>). The approval itself moves nothing: every transfer through it is a payment Palisec co-signs, so it does not count
        against the spending limits. Renew it the same way when it runs low.
      </p>
      <CodeBlock code={APPROVE} />

      <h2 id="sdk">From the SDKs</h2>
      <p>The helper fetches the URL; on a <code>402</code> with a tender-swap option it gets Tender&apos;s quote, asks Palisec, signs with the agent&apos;s key, adds Palisec&apos;s signature and fetches again with the payment.</p>
      <CodeBlock code={TS} />
      <CodeBlock code={PY} />
      <p>
        A payment held for a person throws, or waits with <code>waitForApproval</code> / <code>wait_for_approval</code>; Palisec&apos;s signature is then
        fetched from <code>POST /v1/payments/x402/{"{id}"}/signature</code>. After settlement the helper reports the transaction
        (<code>POST /v1/payments/x402/{"{id}"}/settled</code>), and Palisec checks on chain that it is this payment&apos;s settlement.
      </p>

      <h2 id="record">What each decision records</h2>
      <p>
        Every payment and every refusal is a decision like any other, with its checks. The payment check keeps the merchant, the amount the merchant
        gets, the token and the most of it that could leave, Tender&apos;s fee, the resource URL and its hash, the Permit2 nonce and deadline, and the
        digest Palisec would sign. The agent&apos;s page in the console lists them, with the settlement transaction once paid.
      </p>

      <h2 id="limits">Limits</h2>
      <ul>
        <li>Tender&apos;s settlement contract is not audited, and Tender caps payment sizes on chain. Keep <code>max_payment_usd_micros</code> small.</li>
        <li>The agent&apos;s key and the recovery key together can still sign without Palisec, as for any transaction, until the account is <Link href="/docs/treasury-guard#fully-bound">fully bound</Link>.</li>
        <li>A held payment must be approved before its signature expires (at most five minutes with Tender); otherwise the agent asks again.</li>
      </ul>
      <p>
        Run end to end on a fresh demo account on mainnet, with refusals, decision IDs and the settlement transaction:{" "}
        <Link href="/proof/x402-payments">x402 payments proof</Link>.
      </p>
    </DocArticle>
  );
}
