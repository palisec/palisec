import { describe, expect, it } from "vitest";
import { hashTypedData, keccak256, recoverAddress, toHex, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createPalisec, PalisecDeniedError } from "../src/index";
import { PalisecPaymentError, payX402, permit2ApprovalData, safeSignature, TENDER } from "../src/x402";

const KEY = `ps_live_${"ab".repeat(24)}`;
const SAFE = "0x723E34aa07955A23C224Bcd47bF2FB1D1e54C529" as const;
const MERCHANT = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd" as const;
const URL_PAID = "https://api.example.test/gas";
const OP_ID = "11111111-2222-3333-4444-555555555555";

const b64 = (o: unknown) => btoa(JSON.stringify(o));
const unb64 = (s: string) => JSON.parse(atob(s));

const required = {
  x402Version: 2,
  resource: { url: URL_PAID, description: "gas" },
  accepts: [
    { scheme: "exact", network: "eip155:4663", amount: "10000", asset: TENDER.usdg, payTo: MERCHANT, maxTimeoutSeconds: 300 },
    { scheme: "tender-swap", network: "eip155:4663", amount: "10000", asset: TENDER.usdg, payTo: MERCHANT, maxTimeoutSeconds: 300, extra: { facilitator: TENDER.facilitator, settlement: TENDER.settlement, permit2: TENDER.permit2 } },
  ],
};

/** A stand-in for the API, Tender's quote and PALISEC, with a real co-signer key signing the SafeMessage it is asked for. */
function world(decision: "ALLOW" | "DENY" = "ALLOW") {
  const agent = privateKeyToAccount(generatePrivateKey());
  const cosigner = privateKeyToAccount(generatePrivateKey());
  const seen: { palisec?: Record<string, unknown>; paid?: Record<string, unknown>; settled?: string; digest?: Hex } = {};
  const f = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    if (url === URL_PAID) {
      const pay = headers.get("PAYMENT-SIGNATURE");
      if (!pay) return new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": b64(required) } });
      seen.paid = unb64(pay);
      return new Response('{"gas":"ok"}', { status: 200, headers: { "PAYMENT-RESPONSE": b64({ success: true, transaction: `0x${"cd".repeat(32)}`, network: "eip155:4663" }) } });
    }
    if (url.endsWith("/quote")) return Response.json({ fee: "2000", maxAmountIn: "12000", settlement: TENDER.settlement, expiresAt: 0 });
    if (url.endsWith("/payments/x402")) {
      const body = JSON.parse(String(init?.body)) as Record<string, any>;
      seen.palisec = body;
      const digest = hashTypedData({
        domain: { name: "Permit2", chainId: 4663, verifyingContract: body.permit2 },
        types: {
          PermitWitnessTransferFrom: [
            { name: "permitted", type: "TokenPermissions" },
            { name: "spender", type: "address" },
            { name: "nonce", type: "uint256" },
            { name: "deadline", type: "uint256" },
            { name: "witness", type: "Payment" },
          ],
          TokenPermissions: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }],
          Payment: [{ name: "merchant", type: "address" }, { name: "amountOut", type: "uint256" }, { name: "fee", type: "uint256" }, { name: "resource", type: "bytes32" }],
        },
        primaryType: "PermitWitnessTransferFrom",
        message: {
          permitted: { token: body.permit.token, amount: BigInt(body.permit.amount) },
          spender: body.spender,
          nonce: BigInt(body.permit.nonce),
          deadline: BigInt(body.permit.deadline),
          witness: { merchant: body.payment.merchant, amountOut: BigInt(body.payment.amount_out), fee: BigInt(body.payment.fee), resource: body.payment.resource },
        },
      });
      seen.digest = digest;
      const typed = { domain: { chainId: 4663, verifyingContract: SAFE }, types: { SafeMessage: [{ name: "message", type: "bytes" }] }, primaryType: "SafeMessage", message: { message: digest } } as const;
      const allowed = decision === "ALLOW";
      return Response.json({
        operation_id: OP_ID, request_id: body.request_id, decision, state: allowed ? "authorized" : "denied", reason_code: allowed ? null : "PS_PAY_004",
        message: allowed ? "Authorized." : "Merchant not on the list.", retryable: false, policy_id: "p", policy_version: 1, authorization_id: null, expires_at: null, checks: [], dry_run: false,
        x402: { permit2_digest: digest, safe_message_hash: hashTypedData(typed), palisec_signer: allowed ? cosigner.address : null, palisec_signature: allowed ? await cosigner.signTypedData(typed) : null },
      });
    }
    if (url.endsWith("/settled")) {
      seen.settled = JSON.parse(String(init?.body)).transaction_hash;
      return Response.json({ operation_id: OP_ID, request_id: "r", decision: "ALLOW", state: "authorized", reason_code: null, message: "", retryable: false, policy_id: "p", policy_version: 1, authorization_id: null, expires_at: null, checks: [], dry_run: false });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const palisec = createPalisec({ apiKey: KEY, fetch: f, maxRetries: 0 });
  return { agent, cosigner, seen, f, palisec };
}

describe("x402 payments from a PALISEC smart account (tender-swap)", () => {
  it("pays a 402 with the account's two-owner signature after PALISEC allows it", async () => {
    const w = world();
    const r = await payX402({ palisec: w.palisec, signer: w.agent, account: SAFE, fetch: w.f }, URL_PAID);
    expect(r.response.status).toBe(200);
    expect(r.transactionHash).toBe(`0x${"cd".repeat(32)}`);
    expect(w.seen.settled).toBe(r.transactionHash);

    // PALISEC was asked about exactly what the API required.
    const asked = w.seen.palisec as Record<string, any>;
    expect(asked.requirements).toMatchObject({ scheme: "tender-swap", amount: "10000" });
    expect(asked.requirements.pay_to.toLowerCase()).toBe(MERCHANT);
    expect(asked.payment.resource).toBe(keccak256(toHex(URL_PAID)));
    expect(asked.permit).toMatchObject({ token: TENDER.usdg, amount: "12000" });

    // The payload carries Tender's fields and the Safe signature: both owners, sorted by address.
    const paid = w.seen.paid as Record<string, any>;
    expect(paid.x402Version).toBe(2);
    expect(paid.accepted.scheme).toBe("tender-swap");
    expect(paid.payload.payer).toBe(SAFE);
    const sig = paid.payload.signature as Hex;
    expect(sig.length).toBe(2 + 130 * 2);
    const typedHash = hashTypedData({
      domain: { chainId: 4663, verifyingContract: SAFE },
      types: { SafeMessage: [{ name: "message", type: "bytes" }] },
      primaryType: "SafeMessage",
      message: { message: w.seen.digest! },
    });
    const signers = await Promise.all([0, 1].map((i) => recoverAddress({ hash: typedHash, signature: `0x${sig.slice(2 + i * 130, 2 + (i + 1) * 130)}` as Hex })));
    const expected = [w.agent.address, w.cosigner.address].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
    expect(signers).toEqual(expected);
  });

  it("a refusal throws PalisecDeniedError and pays nothing", async () => {
    const w = world("DENY");
    await expect(payX402({ palisec: w.palisec, signer: w.agent, account: SAFE, fetch: w.f }, URL_PAID)).rejects.toBeInstanceOf(PalisecDeniedError);
    expect(w.seen.paid).toBeUndefined();
  });

  it("refuses a quote above the client's fee cap before asking PALISEC", async () => {
    const w = world();
    await expect(payX402({ palisec: w.palisec, signer: w.agent, account: SAFE, fetch: w.f, maxFeePerCall: 1000n }, URL_PAID)).rejects.toBeInstanceOf(PalisecPaymentError);
    expect(w.seen.palisec).toBeUndefined();
  });

  it("a response other than 402 is returned as it is", async () => {
    const w = world();
    const r = await payX402({ palisec: w.palisec, signer: w.agent, account: SAFE, fetch: (async () => new Response("free")) as typeof fetch }, URL_PAID);
    expect(r.operation).toBeNull();
    expect(await r.response.text()).toBe("free");
  });

  it("orders owner signatures by address and normalizes v", () => {
    const a = { signer: "0x2000000000000000000000000000000000000000" as const, signature: `0x${"11".repeat(64)}00` as Hex };
    const b = { signer: "0x1000000000000000000000000000000000000000" as const, signature: `0x${"22".repeat(64)}1c` as Hex };
    expect(safeSignature([a, b])).toBe(`0x${"22".repeat(64)}1c${"11".repeat(64)}1b`);
  });

  it("encodes the capped Permit2 approval", () => {
    expect(permit2ApprovalData(1_000_000n)).toBe(`0x095ea7b3${"0".repeat(24)}000000000022d473030f116ddee9f6b43ac78ba3${"0".repeat(59)}f4240`);
  });
});
