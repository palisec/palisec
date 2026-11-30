import type { Metadata } from "next";
import Link from "next/link";
import { pageOpenGraph } from "@/lib/seo";
import { CodeBlock } from "@/components/copy-button";
import { DocArticle } from "@/components/doc";

export const metadata: Metadata = {
  title: "Control epochs",
  description:
    "Grants end at a sale: a policy bound to a control fingerprint (Department of Jazz Standard No. 1) stops every decision and owner-side action when control of the account changes. Plus a deny on changes to a Safe's owners, threshold, modules, guard or fallback handler, and imported deny lists.",
  alternates: { canonical: "/docs/control-epochs" },
  openGraph: pageOpenGraph("/docs/control-epochs"),
};

const BINDING = `"schema_version": "1.7",
"control_binding": {
  "resolver": "0x7b9F2Ef16eAEa276eE9f2884A22A1b33A470c959",   // Standard No. 1 v1.2 (AccountV3)
  "token": "0x…the NFT whose ownership path controls the account",
  "token_id": "1",
  "fingerprint": "0x…controlOf(token, tokenId).fingerprint at publication"
}`;

const CONFIG = `"schema_version": "1.7",
"account_config": { "allow": ["modules"] }   // absent: no configuration change is allowed`;

const READ = `import { createPublicClient, http, parseAbi } from "viem";

const client = createPublicClient({ transport: http("https://rpc.mainnet.chain.robinhood.com") });
const abi = parseAbi(["function controlOf(address,uint256) view returns ((address root, bytes32 fingerprint, uint8 depth, bool guarded))"]);
const c = await client.readContract({ address: "0x7b9F2Ef16eAEa276eE9f2884A22A1b33A470c959", abi, functionName: "controlOf", args: [token, tokenId] });
console.log(c.root, c.fingerprint, c.guarded);`;

export default function ControlEpochsDocsPage() {
  return (
    <DocArticle
      title="Control epochs"
      lede="Limits should survive a sale, and grants should end with it. A policy bound to a control fingerprint keeps its limits on the account when the account's NFT is sold, its Safe owners or modules change, or its EIP-7702 holder is re-delegated, but nothing the earlier controller granted is honoured until the current controller publishes the policy again."
      maturity="service"
      compat="Policy schema 1.7 · Robinhood Chain 4663"
    >
      <h2 id="binding">Control binding</h2>
      <p>
        Department of Jazz Standard No. 1 (Control Epochs) gives every token-controlled account a <code>bytes32</code> control
        fingerprint over its ownership path. Resolver v1.2 includes a Safe root&apos;s whole configuration (owners, threshold,
        enabled modules, singleton, guard, fallback handler and module guard) and the root&apos;s code, so a sale, a Safe change or an
        EIP-7702 re-delegation all change it. A policy names the resolver, the token and the fingerprint at publication:
      </p>
      <CodeBlock code={BINDING} />
      <ul>
        <li><strong>Every decision</strong> reads the resolver first. Another fingerprint, or a path the resolver reports as unguarded, is <code>PS_CONTROL_001</code>. A resolver that cannot be read, or a read older than 60 s, is <code>PS_STATE_001</code>. Both engines run the check.</li>
        <li><strong>Every owner-side action</strong> is refused with <code>PS_CONTROL_001</code> while control is changed: publishing a version, queueing a change in the loosening delay, approving a held operation, creating or rotating an agent key, adding members, holder-mandate changes and passed votes. The member must also control the current root (the root itself, or an owner of a Safe root).</li>
        <li><strong>Taking over after a sale:</strong> the new controller signs in with a wallet that controls the current root and publishes a version with the current fingerprint. That counts as loosening, so it waits out the organization&apos;s loosening delay before it decides.</li>
        <li><strong>Trusted resolvers only:</strong> the two v1.2 instances on Robinhood Chain, <code>0x7b9F…c959</code> (AccountV3) and <code>0x72f1…3f28</code> (AccountV3 and IndenturedAccount). Any other resolver reads as unavailable, so a policy cannot pick one that never changes.</li>
      </ul>
      <CodeBlock code={READ} />

      <h2 id="account-config">Changes to a Safe&apos;s configuration</h2>
      <p>
        An enabled module can move funds without the threshold-2 signatures, and a guard or fallback handler can change what the
        account accepts. A call from the account to itself that enables or disables a module, sets a guard, module guard or fallback
        handler, or changes owners or the threshold is denied with <code>PS_SAFE_001</code> on every schema version, even when the
        account and the selector are allowlisted, unless the policy lists that kind of change:
      </p>
      <CodeBlock code={CONFIG} />
      <p>
        Kinds: <code>owners</code>, <code>threshold</code>, <code>modules</code>, <code>guard</code>, <code>fallback_handler</code>. Adding or
        removing an owner needs both <code>owners</code> and <code>threshold</code>. Allowing a kind loosens the policy, so it waits out
        the loosening delay. Palisec only ever co-signs a call (never a delegate call), so a configuration change cannot be hidden in a
        multisend.
      </p>

      <h2 id="deny-lists">Imported deny lists</h2>
      <p>
        New Jazz City&apos;s poisoner feed (look-alike addresses, poisoners and fake tokens, each listed with on-chain evidence) is
        imported every hour as an extra deny source. The target and every address in the calldata (a transfer recipient, a spender) are
        checked; a match is <code>PS_POLICY_003</code>.
      </p>
      <ul>
        <li>An update is kept only if it is for chain 4663, is well-formed, lists no official contract or demo account, and adds at most 200 entries at once. Anything else is refused and the last good list stays.</li>
        <li>An import only adds entries. An entry missing from a later fetch stays listed, so a wrong, poisoned or missing feed can never loosen a decision.</li>
        <li>Status (counts and times): <code>GET /api/v1/public/deny-feed</code>.</li>
      </ul>

      <h2 id="fork-tests">Fork tests</h2>
      <p>
        Six cases run on a Robinhood Chain mainnet fork against both v1.2 resolvers, the ERC-8511 registry v3 and the live demo Safes:
        a JazzCat&apos;s account sold (limits stay, grants refused, still dead after a buy-back), a Safe root rotating an owner, an EIP-7702
        holder re-delegated, standing approvals left at a sale, and a module enabled on a Safe root (v1.2 reports a control change and
        the earlier grant is refused).
      </p>

      <h2 id="codes">Reason codes</h2>
      <table>
        <thead><tr><th>Code</th><th>Meaning</th><th>Retry</th></tr></thead>
        <tbody>
          <tr><td><code>PS_SAFE_001</code></td><td>Change to the account&apos;s owners, threshold, modules, guard or fallback handler not allowed</td><td>No</td></tr>
          <tr><td><code>PS_CONTROL_001</code></td><td>Control of the account changed: the current controller must publish the policy again</td><td>No</td></tr>
          <tr><td><code>PS_POLICY_003</code></td><td>Address on an imported deny list</td><td>No</td></tr>
        </tbody>
      </table>
      <p>
        All codes: <Link href="/docs/errors">Errors</Link>. Policy fields: <Link href="/docs/policies">Policies</Link>.
      </p>
    </DocArticle>
  );
}
