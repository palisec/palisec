import type { Metadata } from "next";
import Link from "next/link";
import { pageOpenGraph } from "@/lib/seo";
import { CodeBlock } from "@/components/copy-button";
import { DocArticle } from "@/components/doc";

export const metadata: Metadata = {
  title: "Token safety",
  description:
    "An agent cannot buy or approve a token that QHooks QProof rates danger or not sellable. Missing, partial or too old reports are never clear; tokens on watch follow the policy. Selling a token the account already holds is never blocked.",
  alternates: { canonical: "/docs/token-safety" },
  openGraph: pageOpenGraph("/docs/token-safety"),
};

const RULE = `"schema_version": "1.8",
"token_safety": {
  "enabled": true,
  "source": "qproof",
  "on_incomplete": "deny",                 // or "review": hold for a person; never allow
  "on_watch": "review",                    // "allow" | "review" | "deny"
  "watch_review_above_usd_micros": "50000000",  // review a watched token from $50 of exposure ("0": always)
  "max_report_age_seconds": 21600,           // 6 hours; the policy's age decides, not QHooks' stale flag
  "fetch": "cached",                       // or "paid": see below
  "exempt_tokens": ["0x…WETH", "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"]   // tokens the agent trades against (USDG)
}`;

const READ = `curl "https://qhooks.com/api/v1/agent/qproof-check?chain=4663&token=0x…&request=false"
# verdict.level, verdict.counts.requiredMissing, keyNumbers.sellable, stale, freshness.checkedAt, freshness.block, links.report`;

export default function TokenSafetyDocsPage() {
  return (
    <DocArticle
      title="Token safety"
      lede="An agent should not be able to buy a honeypot because its model was told the token is fine. With token safety on, every token an operation would bring into the account, or grant an allowance on, needs a QHooks QProof report first, and Palisec decides from that report, not from the agent."
      maturity="service"
      compat="Policy schema 1.8 · Robinhood Chain 4663 · QHooks QProof"
    >
      <h2 id="rule">The rule</h2>
      <CodeBlock code={RULE} />
      <ul>
        <li><strong>Denied (<code>PS_TOKEN_001</code>):</strong> the report rates the token <em>danger</em>, or QProof&apos;s sell simulation could not sell it (<code>keyNumbers.sellable</code> is false). A danger rating is denied even when the report is old.</li>
        <li><strong>Not safe yet (<code>PS_TOKEN_002</code>, deny or hold per <code>on_incomplete</code>, retryable):</strong> no report, a token QHooks has not checked, a report with a required check missing, one checked longer ago than <code>max_report_age_seconds</code> (the policy decides the age; QHooks&apos; own stale flag is recorded but does not decide), or QHooks down, slow or returning something malformed. A missing, partial or unknown report never counts as clear.</li>
        <li><strong>On watch (<code>PS_TOKEN_003</code>):</strong> <code>on_watch</code> decides: allow, deny, or hold for a person when the operation&apos;s exposure reaches <code>watch_review_above_usd_micros</code>. A report that is partly checked with only optional checks missing is treated as watch.</li>
        <li><strong>Clear, or info</strong> (an issuer stablecoin, never clear and never danger): the policy&apos;s other rules decide.</li>
      </ul>

      <h2 id="which">Which tokens are checked</h2>
      <ul>
        <li>Every token the simulation shows coming into the account (a swap&apos;s output, a token sent to it, one handed over by a contract&apos;s receive function) and every token the request declares it will receive.</li>
        <li>Every token the operation grants an allowance on: <code>approve</code>, <code>increaseAllowance</code>, an EIP-2612 <code>permit</code>, a Permit2 <code>approve</code>, and allowances the simulation shows.</li>
        <li><strong>Not checked:</strong> tokens the account spends or sends, and an allowance on a token the account already holds (read on chain before the decision). Selling or sending a token is never blocked by this rule, so an agent can always exit a token that turns bad. <code>exempt_tokens</code> (at most 20) are never checked; use it for the tokens an agent pays with.</li>
        <li>While the rule is on, every call is simulated, including ETH sent with no calldata. Without a simulation the tokens an operation acquires are unknown, which is <code>PS_TOKEN_002</code>.</li>
      </ul>

      <h2 id="source">Where the report comes from</h2>
      <p>
        Before each decision the server reads QHooks&apos; free saved report for each token, the same answer as QHooks&apos;
        <code>qproof_check</code> MCP tool. A report older than 15 minutes asks QHooks to refresh it, so a retry a little later usually
        finds a current one. Answers are cached for 30 seconds; each read times out after 8 seconds.
      </p>
      <CodeBlock code={READ} />
      <p>
        <strong>Paid reports:</strong> Palisec never pays QHooks and never accepts a report from the agent. With{" "}
        <code>&quot;fetch&quot;: &quot;paid&quot;</code>, a <code>PS_TOKEN_002</code> denial also names QHooks&apos; paid fresh scan for the
        token (x402, paid in USDG by the agent itself, charged only when the required checks finish). Once the scan completes,
        QHooks&apos; saved report is current and the agent retries.
      </p>

      <h2 id="record">What each decision keeps</h2>
      <p>
        The token safety check of every decision keeps the report it used for each token: the level, sellable, stale, flags, the
        report&apos;s check time and block, and the link to QHooks&apos; readable report. A denial can be checked against QHooks&apos;
        own report. The engines (Rust and the TypeScript reference) both run the check and must agree.
      </p>

      <h2 id="changes">Turning it on and off</h2>
      <p>
        Adding the rule, denying instead of holding, denying watched tokens, a shorter maximum age or removing an exempt token
        tighten and apply at once. Turning it off, holding instead of denying, a looser watch rule, a longer maximum age, a higher
        review line, a new exempt token or another fetch mode loosen and wait out the{" "}
        <Link href="/docs/policies#loosening-delay">loosening delay</Link> and any lock. Reason codes are listed under{" "}
        <Link href="/docs/errors">Reason codes</Link>.
      </p>
      <p>
        Decisions made on palisec.tech under a token safety policy, with the QProof record each one used:{" "}
        <Link href="/proof/token-safety">token safety proof</Link>.
      </p>
    </DocArticle>
  );
}
