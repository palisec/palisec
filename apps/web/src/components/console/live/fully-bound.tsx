"use client";

import { useState } from "react";
import { concatHex, encodeAbiParameters, encodeFunctionData, getAddress, parseAbi, type Address, type Hex } from "viem";
import { explorerAddress, explorerTx, networkLabel, walletChainParams, type NetworkId } from "@/lib/networks";
import { connectAs } from "@/lib/browser-wallet";
import { shortHex } from "@/lib/units";
import { Btn, Field, inputCls, KV, Mono, Notice, Panel, Pill } from "../kit";
import { LoadError, Loading, useAction } from "./common";
import { api, can, useConsoleSession, useLive } from "./session";

interface Binding {
  account: Address;
  chain_id: number;
  locked_until: number | null;
  seconds_left: number;
  suggested_delay_seconds: number;
  recovery: { state: string; explanation: string; threshold: number | null; owners: { address: Address; role: "palisec" | "key" | "contract"; min_delay_seconds: number | null; checked: boolean }[] };
  timelock: { version: string; creation_code: Hex };
}
interface SwapAnswer {
  operation_id: string | null;
  decision: string;
  reason_code: string | null;
  message: string;
  safe_tx: { to: Address; value: string; data: Hex; operation: number; safeTxGas: string; baseGas: string; gasPrice: string; gasToken: Address; refundReceiver: Address; nonce: string } | null;
  palisec_signer?: Address;
  palisec_signature: Hex | null;
}

const EXEC = parseAbi([
  "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)",
]);
const ZERO = "0x0000000000000000000000000000000000000000";
const DAY = 86400;
const utc = (s: number) => `${new Date(s * 1000).toISOString().replace(".000Z", "").replace("T", " ")} UTC`;

async function waitFor(eth: { request(a: { method: string; params?: unknown[] }): Promise<unknown> }, tx: Hex) {
  for (let i = 0; i < 90; i++) {
    const r = (await eth.request({ method: "eth_getTransactionReceipt", params: [tx] })) as { status?: string; contractAddress?: string | null } | null;
    if (r?.status === "0x1") return r;
    if (r?.status === "0x0") throw new Error("The transaction reverted. Nothing changed.");
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error("No receipt after three minutes. Check the transaction in your wallet.");
}

/**
 * Making an account fully bound: the account's status, then a timelock deployed from the member's own wallet, then
 * swapOwner(recovery key → timelock) signed by that key and co-signed by Palisec after both engines check the timelock.
 */
export function FullyBound({ account, chainId }: { account: Address; chainId: NetworkId }) {
  const { me, org } = useConsoleSession();
  const st = useLive<Binding>(`/smart-accounts/${account}/binding?chain_id=${chainId}`);
  const act = useAction();
  const [days, setDays] = useState<string>("");
  const [timelock, setTimelock] = useState<{ address: Address; tx: Hex } | null>(null);
  const [answer, setAnswer] = useState<SwapAnswer | null>(null);
  const [done, setDone] = useState<Hex | null>(null);
  const manage = can.manage(org?.role);
  const b = st.data;
  if (st.error) return <LoadError error={st.error} />;
  if (!b) return <Loading what="the account's owners" />;

  const bound = b.recovery.state === "timelock";
  const mine = me?.address ? b.recovery.owners.find((o) => o.address.toLowerCase() === me.address.toLowerCase()) : undefined;
  const minDays = Math.ceil(b.seconds_left / DAY);
  const suggested = Math.ceil(b.suggested_delay_seconds / DAY);
  const chosenDays = days === "" ? suggested : Number(days);
  const bypass = b.recovery.owners.filter((o) => o.role !== "palisec");

  async function wallet() {
    if (!me?.address) throw new Error("Sign in first.");
    const { eth, from } = await connectAs(me.address);
    const params = walletChainParams(chainId);
    try {
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: params.chainId }] });
    } catch (e) {
      if ((e as { code?: number }).code !== 4902) throw e;
      await eth.request({ method: "wallet_addEthereumChain", params: [params] });
    }
    if (Number(await eth.request({ method: "eth_chainId" })) !== chainId) throw new Error(`Switch your wallet to ${networkLabel(chainId)} and try again.`);
    return { eth, from: getAddress(from) };
  }

  const deploy = () =>
    act.run(async () => {
      if (!Number.isInteger(chosenDays) || chosenDays * DAY < b.seconds_left) throw new Error(`The delay must be at least ${minDays} days, the time left on the lock.`);
      const { eth, from } = await wallet();
      const args = encodeAbiParameters(
        [{ type: "uint256" }, { type: "address[]" }, { type: "address[]" }, { type: "address" }],
        [BigInt(chosenDays * DAY), [from], [ZERO], ZERO],
      );
      const tx = (await eth.request({ method: "eth_sendTransaction", params: [{ from, data: concatHex([b.timelock.creation_code, args]) }] })) as Hex;
      const r = await waitFor(eth, tx);
      if (!r.contractAddress) throw new Error("The deployment created no contract.");
      const address = getAddress(r.contractAddress);
      setTimelock({ address, tx });
      return address;
    }, (a) => `Timelock deployed at ${a}.`);

  const swap = () =>
    act.run(async () => {
      if (!timelock) throw new Error("Deploy the timelock first.");
      const { eth, from } = await wallet();
      const r = await api<SwapAnswer>(`/smart-accounts/${account}/owner-swap?chain_id=${chainId}`, {
        method: "POST",
        body: { old_owner: from, new_owner: timelock.address, timelock_deploy_tx: timelock.tx, confirm: true },
      });
      setAnswer(r);
      if (r.decision !== "ALLOW" || !r.safe_tx || !r.palisec_signature || !r.palisec_signer) throw new Error(`${r.reason_code ?? r.decision}: ${r.message}`);
      const t = r.safe_tx;
      const typed = {
        types: {
          EIP712Domain: [{ name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }],
          SafeTx: [
            { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" }, { name: "operation", type: "uint8" },
            { name: "safeTxGas", type: "uint256" }, { name: "baseGas", type: "uint256" }, { name: "gasPrice", type: "uint256" },
            { name: "gasToken", type: "address" }, { name: "refundReceiver", type: "address" }, { name: "nonce", type: "uint256" },
          ],
        },
        primaryType: "SafeTx",
        domain: { chainId, verifyingContract: account },
        message: t,
      };
      const mineSig = (await eth.request({ method: "eth_signTypedData_v4", params: [from, JSON.stringify(typed)] })) as Hex;
      // The Safe wants signatures ordered by signer address.
      const sigs = [
        { by: from.toLowerCase(), sig: mineSig },
        { by: r.palisec_signer.toLowerCase(), sig: r.palisec_signature },
      ].sort((x, y) => (x.by < y.by ? -1 : 1));
      const data = encodeFunctionData({
        abi: EXEC,
        functionName: "execTransaction",
        args: [t.to, 0n, t.data, t.operation, 0n, 0n, 0n, t.gasToken, t.refundReceiver, concatHex(sigs.map((s) => s.sig))],
      });
      const tx = (await eth.request({ method: "eth_sendTransaction", params: [{ from, to: account, data }] })) as Hex;
      await waitFor(eth, tx);
      await api(`/smart-accounts/${account}/owner-swap/${r.operation_id}/executed?chain_id=${chainId}`, { method: "POST", body: { transaction_hash: tx } });
      setDone(tx);
      st.reload();
      return tx;
    }, () => "The recovery owner is now the timelock. The account is fully bound.");

  return (
    <div className="space-y-4">
      <KV
        rows={[
          ["Status", <Pill key="s" tone={bound ? "allow" : "deny"}>{bound ? "Fully bound" : "The team can bypass these rules"}</Pill>],
          ["Locked until", <Mono key="l" className="text-soft">{b.locked_until ? utc(b.locked_until) : "no treasury lock"}</Mono>],
          [
            "Can sign without Palisec",
            <span key="w" className="space-x-2">
              {bypass.map((o) => (
                <Mono key={o.address}>{`${shortHex(o.address)}${o.role === "contract" ? " (contract)" : ""}`}</Mono>
              ))}
            </span>,
          ],
        ]}
      />
      <p className="text-[12.5px] text-muted">{b.recovery.explanation}</p>
      {bound ? null : !manage ? (
        <p className="text-[13px] text-muted">Making the account fully bound needs the admin or owner role.</p>
      ) : !mine || mine.role !== "key" ? (
        <Notice tone="review">Sign in with the recovery owner&apos;s wallet (a key that owns this account) to make it fully bound.</Notice>
      ) : (
        <ol className="list-decimal space-y-4 pl-5 text-[13px] text-soft">
          <li className="space-y-2">
            <p>Deploy a timelock from your wallet ({b.timelock.version}). You become its only proposer and canceller, anyone can execute, and nobody holds its admin role, so its rules can only change through its own delay.</p>
            <Field id="fb-days" label="Minimum delay, days" hint={`At least ${minDays} (the time left on the lock); ${suggested} adds a ${suggested - minDays}-day margin.`}>
              <input id="fb-days" className={inputCls} inputMode="numeric" value={days} placeholder={String(suggested)} onChange={(e) => setDays(e.target.value.replace(/[^0-9]/g, ""))} />
            </Field>
            {timelock ? (
              <p>
                Deployed: <a className="text-aqua underline-offset-4 hover:underline" href={explorerAddress(chainId, timelock.address) ?? "#"} target="_blank" rel="noopener noreferrer"><Mono>{timelock.address}</Mono></a>
              </p>
            ) : (
              <Btn variant="primary" disabled={act.busy} onClick={deploy}>{act.busy ? "Waiting for wallet…" : "Deploy the timelock"}</Btn>
            )}
          </li>
          <li className="space-y-2">
            <p>Replace your key with the timelock as an owner. Palisec checks the timelock on chain, then co-signs this one change; your wallet signs it too and sends it.</p>
            <Btn variant="primary" disabled={act.busy || !timelock || !!done} onClick={swap}>{act.busy ? "Waiting for wallet…" : "Replace the recovery owner"}</Btn>
          </li>
        </ol>
      )}
      {act.notice}
      {answer && answer.decision !== "ALLOW" && (
        <Notice tone="deny">{`${answer.reason_code ?? answer.decision}: ${answer.message}${answer.operation_id ? ` Decision ${answer.operation_id}.` : ""}`}</Notice>
      )}
      {done && (
        <p className="text-[12.5px] text-muted">
          Swap transaction: <a className="text-aqua underline-offset-4 hover:underline" href={explorerTx(chainId, done) ?? "#"} target="_blank" rel="noopener noreferrer"><Mono>{shortHex(done)}</Mono></a>
        </p>
      )}
    </div>
  );
}

/** The panel on the Smart accounts page: one account at a time, chosen from the organization's agents. */
export function FullyBoundPanel({ accounts, chainId }: { accounts: Address[]; chainId: NetworkId }) {
  const [pick, setPick] = useState<Address | null>(() => {
    if (typeof window === "undefined") return accounts[0] ?? null;
    const q = new URLSearchParams(window.location.search).get("bind");
    return accounts.find((a) => a.toLowerCase() === q?.toLowerCase()) ?? accounts[0] ?? null;
  });
  if (accounts.length === 0) return null;
  return (
    <Panel id="fully-bound" title="Make it fully bound" bodyClassName="space-y-4 p-4">
      <p className="text-[12.5px] leading-relaxed text-muted">
        The agent&apos;s key and the recovery owner together can sign without Palisec. Replacing the recovery owner with a timelock whose delay outlasts the treasury lock closes that path: any attempt is public on chain long before it can run.
      </p>
      {accounts.length > 1 && (
        <select className={inputCls} aria-label="Account" value={pick ?? ""} onChange={(e) => setPick(e.target.value as Address)}>
          {accounts.map((a) => (
            <option key={a} value={a}>{a}</option>
          ))}
        </select>
      )}
      {pick && <FullyBound key={pick} account={pick} chainId={chainId} />}
    </Panel>
  );
}
