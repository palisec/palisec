/**
 * x402 payments from a PALISEC smart account through Tender's tender-swap scheme (Robinhood Chain).
 *
 * The account is a Safe, so it pays with an ERC-1271 signature: a Permit2 witness transfer to Tender's settlement
 * contract, signed as a SafeMessage by two owners, the agent's key and PALISEC's co-signer. PALISEC co-signs only after
 * the payment passes the account's policy (merchant, token, fee, deadline, per-payment maximum and the spending
 * limits), so the account's own isValidSignature, which the facilitator and Permit2 both call, enforces the decision.
 *
 *   import { payX402 } from "@palisec/sdk/x402";
 *   const { response } = await payX402({ palisec, signer: agentAccount, account: safe }, "https://api.example/data");
 *
 * Needs viem (a peer dependency).
 */
import { concat, getAddress, keccak256, toHex, type Address, type Hex } from "viem";
import type { PalisecClient, PaymentRequestBody } from "./client";
import { PalisecConfigError, PalisecDeniedError, PalisecError } from "./errors";
import type { Operation } from "./types";

export const TENDER = {
  facilitator: "https://facilitator.paywithtender.com",
  settlement: "0x7A93fE8C092b1929d6FFe5085b3619B9071b97C4",
  permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
  usdg: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
} as const satisfies Record<string, string>;

const HEADER_PAYMENT = "PAYMENT-SIGNATURE";
const HEADER_REQUIRED = "PAYMENT-REQUIRED";
const HEADER_RESPONSE = "PAYMENT-RESPONSE";

/** The agent's key: anything that signs EIP-712 typed data (a viem LocalAccount works). */
export interface PaymentSigner {
  address: Address;
  signTypedData(args: {
    domain: { chainId: number; verifyingContract: Address };
    types: { SafeMessage: readonly { name: string; type: string }[] };
    primaryType: "SafeMessage";
    message: { message: Hex };
  }): Promise<Hex>;
}

export interface PayX402Options {
  palisec: PalisecClient;
  /** The agent's own key (an owner of the account). */
  signer: PaymentSigner;
  /** The agent's PALISEC smart account (the Safe that pays). */
  account: Address;
  /** Token to pay with. Default USDG (no Tender fee). */
  payWith?: Address;
  /** Refuse a quote whose Tender fee is above this, in USDG units (6 decimals). Default $0.10. */
  maxFeePerCall?: bigint;
  /** Wait for a person to approve a held payment. Default false: a held payment throws. */
  waitForApproval?: boolean;
  approvalTimeoutMs?: number;
  fetch?: typeof fetch;
}

export interface X402Requirements {
  scheme: string;
  network: string;
  amount: string;
  asset: Address;
  payTo: Address;
  maxTimeoutSeconds: number;
  extra?: { facilitator?: string; settlement?: Address; permit2?: Address };
}

interface PaymentRequired {
  x402Version: number;
  resource: { url: string; description?: string; mimeType?: string };
  accepts: X402Requirements[];
}

interface SwapQuote {
  fee: string;
  maxAmountIn: string;
  settlement: Address;
  expiresAt: number;
}

export interface X402Payment {
  /** The response to the paid request. */
  response: Response;
  /** PALISEC's decision on the payment (null when the API did not ask for one). */
  operation: Operation | null;
  /** The facilitator's settlement transaction, when the API returned it. */
  transactionHash: Hex | null;
}

/** A payment the API asked for that could not be made: no tender-swap option, a bad quote, a held payment. */
export class PalisecPaymentError extends PalisecError {
  override readonly name = "PalisecPaymentError";
  constructor(message: string, code = "PS_SDK_PAYMENT", readonly operation: Operation | null = null) {
    super(message, code);
  }
}

const b64encode = (s: string): string => {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};
const b64decode = (s: string): string => new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));

const randomUint256 = (): string => {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return BigInt(`0x${[...b].map((x) => x.toString(16).padStart(2, "0")).join("")}`).toString();
};

/** A 65-byte ECDSA signature with v = 27 or 28, the form a Safe takes as a direct owner signature. */
const normalize = (sig: Hex): Hex => {
  if (!/^0x[0-9a-fA-F]{130}$/.test(sig)) throw new PalisecConfigError("A signature must be 65 bytes of hex");
  const v = parseInt(sig.slice(130, 132), 16);
  return (v === 0 || v === 1 ? `${sig.slice(0, 130)}${(v + 27).toString(16)}` : sig).toLowerCase() as Hex;
};

/** The account's signature: owner signatures sorted by owner address, concatenated (Safe's checkSignatures). */
export function safeSignature(signatures: { signer: Address; signature: Hex }[]): Hex {
  const sorted = [...signatures].sort((a, b) => (BigInt(a.signer) < BigInt(b.signer) ? -1 : 1));
  return concat(sorted.map((s) => normalize(s.signature)));
}

async function paymentRequired(res: Response): Promise<PaymentRequired> {
  const header = res.headers.get(HEADER_REQUIRED);
  if (header) return JSON.parse(b64decode(header)) as PaymentRequired;
  return (await res.json()) as PaymentRequired;
}

/**
 * Fetches `url`; if the API answers 402 with a tender-swap option, pays it from the account with PALISEC in the loop
 * and fetches again with the payment. Throws PalisecDeniedError when the policy refuses the payment (nothing is
 * signed by PALISEC, nothing is paid).
 */
export async function payX402(opts: PayX402Options, url: string, init: RequestInit = {}): Promise<X402Payment> {
  const f = (opts.fetch ?? globalThis.fetch).bind(globalThis);
  const chainId = opts.palisec.chainId;
  const account = getAddress(opts.account);
  const first = await f(url, init);
  if (first.status !== 402) return { response: first, operation: null, transactionHash: null };

  const required = await paymentRequired(first);
  const req = (required.accepts ?? []).find((a) => a.scheme === "tender-swap" && a.network === `eip155:${chainId}`);
  if (!req) throw new PalisecPaymentError("The API offers no tender-swap payment on this network; a smart account pays through tender-swap.");
  const facilitator = req.extra?.facilitator ?? TENDER.facilitator;
  const settlement = getAddress(req.extra?.settlement ?? TENDER.settlement);
  const permit2 = getAddress(req.extra?.permit2 ?? TENDER.permit2);
  const payWith = getAddress(opts.payWith ?? TENDER.usdg);

  const quoted = await f(`${facilitator.replace(/\/+$/, "")}/quote`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tokenIn: payWith, amount: req.amount }) });
  const q = (await quoted.json()) as SwapQuote & { error?: string };
  if (!quoted.ok || q.error) throw new PalisecPaymentError(`Tender's quote failed: ${q.error ?? quoted.status}`);
  if (q.settlement.toLowerCase() !== settlement.toLowerCase()) throw new PalisecPaymentError("The quote names another settlement contract than the API.");
  if (BigInt(q.fee) > (opts.maxFeePerCall ?? 100_000n)) throw new PalisecPaymentError(`Tender's fee ${q.fee} is above this client's fee cap.`);

  const deadline = Math.floor(Date.now() / 1000) + Math.min(req.maxTimeoutSeconds || 300, 300);
  const body: PaymentRequestBody = {
    request_id: `x402_${crypto.randomUUID()}`,
    resource_url: required.resource.url,
    requirements: { scheme: "tender-swap", network: req.network, amount: req.amount, asset: getAddress(req.asset), pay_to: getAddress(req.payTo) },
    permit: { token: payWith, amount: q.maxAmountIn, nonce: randomUint256(), deadline },
    payment: { merchant: getAddress(req.payTo), amount_out: req.amount, fee: q.fee, resource: keccak256(toHex(required.resource.url)) },
    spender: settlement,
    permit2,
    pay_with: payWith,
  };
  const decided = await opts.palisec.requestPayment(body);
  let op = decided.operation;
  let sig = decided.signature;
  if (op.decision === "DENY") throw new PalisecDeniedError(op);
  if (op.state === "pending_approval") {
    if (!opts.waitForApproval) throw new PalisecPaymentError("The payment is held for a person to approve.", "PS_HUMAN_001", op);
    op = await opts.palisec.waitForApproval(op.operationId!, { ...(opts.approvalTimeoutMs ? { timeoutMs: opts.approvalTimeoutMs } : {}) });
    sig = await opts.palisec.paymentSignature(op.operationId!);
  }
  if (!sig.palisecSignature || !sig.palisecSigner) throw new PalisecPaymentError("PALISEC did not co-sign the payment.", "PS_AUTH_002", op);

  const mine = await opts.signer.signTypedData({
    domain: { chainId, verifyingContract: account },
    types: { SafeMessage: [{ name: "message", type: "bytes" }] },
    primaryType: "SafeMessage",
    message: { message: sig.permit2Digest },
  });
  const signature = safeSignature([
    { signer: getAddress(opts.signer.address), signature: mine },
    { signer: getAddress(sig.palisecSigner), signature: sig.palisecSignature },
  ]);
  const payload = {
    x402Version: 2,
    resource: required.resource,
    accepted: req,
    payload: {
      payer: account,
      permit: { permitted: { token: payWith, amount: q.maxAmountIn }, nonce: body.permit.nonce, deadline: String(deadline) },
      payment: { merchant: body.payment.merchant, amountOut: req.amount, fee: q.fee, resource: body.payment.resource },
      signature,
    },
  };
  const headers = new Headers(init.headers);
  headers.set(HEADER_PAYMENT, b64encode(JSON.stringify(payload)));
  const response = await f(url, { ...init, headers });
  let transactionHash: Hex | null = null;
  const settled = response.headers.get(HEADER_RESPONSE);
  if (settled) {
    try {
      const s = JSON.parse(b64decode(settled)) as { success?: boolean; transaction?: string };
      if (s.success && typeof s.transaction === "string" && /^0x[0-9a-fA-F]{64}$/.test(s.transaction)) transactionHash = s.transaction as Hex;
    } catch {
      transactionHash = null;
    }
  }
  if (transactionHash && op.operationId) op = await opts.palisec.recordPaymentSettlement(op.operationId, transactionHash).catch(() => op);
  return { response, operation: op, transactionHash };
}

/** A fetch that pays x402 APIs from the account with `payX402`. */
export function wrapFetchWithPalisec(opts: PayX402Options): (url: string, init?: RequestInit) => Promise<Response> {
  return async (url, init) => (await payX402(opts, url, init)).response;
}

/** approve(Permit2, amount) on `token`: the one approval payments need. PALISEC allows it up to the policy's cap. */
export function permit2ApprovalData(amount: bigint): Hex {
  return `0x095ea7b3${TENDER.permit2.slice(2).toLowerCase().padStart(64, "0")}${amount.toString(16).padStart(64, "0")}` as Hex;
}
