import "server-only";
import { createPublicClient, erc20Abi, type Address } from "viem";
import type { AssetSimulation, Intent, Policy, TokenSafetyReport } from "@palisec/policy-schema";
import { noReport, parseQproof, qproofUrl, tokensToRead } from "@/lib/token-safety-check";
import { CHAINS, chainTransport, type ChainId } from "./config";
import { logEvent } from "./http";

/*
 * Token safety (schema 1.8): before a decision, read QHooks' QProof report for every token the operation acquires or
 * grants an allowance on. Palisec reads only QHooks' free saved report and never pays for one; an agent that wants a
 * fresh scan buys it from QHooks itself, which updates the saved report Palisec reads. Down, slow, refreshing or
 * malformed answers become "no report", which the engines never treat as clear.
 */

const TIMEOUT_MS = 8000; // QHooks answers in 4 to 7 s
const BALANCE_TIMEOUT_MS = 4000;
const CACHE_MS = 30_000;
const MAX_BYTES = 2_000_000;
const MAX_TOKENS = 8;

export const tokenSafetyOn = (p: Policy | null) => p?.token_safety?.enabled === true;

const cache = new Map<string, { at: number; body: unknown }>();

async function readQproof(chainId: number, token: string): Promise<unknown | null> {
  const key = `${chainId}:${token}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.body;
  try {
    const res = await fetch(qproofUrl(chainId, token), { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "application/json" }, cache: "no-store" });
    if (res.status !== 200) {
      logEvent("info", "qproof.unavailable", { chain_id: chainId, token, status: res.status });
      return null;
    }
    const text = await res.text();
    if (text.length > MAX_BYTES) return null;
    const body = JSON.parse(text) as unknown;
    cache.set(key, { at: Date.now(), body });
    return body;
  } catch (e) {
    logEvent("info", "qproof.unavailable", { chain_id: chainId, token, error: e instanceof Error ? e.name : "error" });
    return null;
  }
}

/** Whether the account holds any of the token (approving a held token is how an agent sells it). Unknown: false. */
async function holds(chainId: number, account: Address, token: Address): Promise<boolean> {
  const chain = CHAINS[chainId as ChainId];
  if (!chain?.enabled) return false;
  try {
    const client = createPublicClient({ transport: chainTransport(chainId as ChainId, BALANCE_TIMEOUT_MS) });
    const bal = await client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [account] });
    return bal > 0n;
  } catch {
    return false;
  }
}

/** The engines' token safety input for one operation, or null when there is nothing the rule needs to read. */
export async function tokenSafetyInput(
  policy: Policy,
  chainId: number,
  account: Address,
  intent: Pick<Intent, "to" | "data" | "asset_intent">,
  sim: AssetSimulation | null | undefined,
  now: number,
): Promise<{ observed_at: number; reports: TokenSafetyReport[] } | null> {
  const rules = policy.token_safety!;
  const tokens = tokensToRead(rules, intent, sim).slice(0, MAX_TOKENS);
  if (tokens.length === 0) return null;
  const reports = await Promise.all(
    tokens.map(async ({ token, approveOnly }) => {
      const [body, held] = await Promise.all([readQproof(chainId, token), approveOnly ? holds(chainId, account, token) : Promise.resolve(false)]);
      return body === null ? noReport(token, held) : parseQproof(body, token, held);
    }),
  );
  return { observed_at: now, reports };
}
