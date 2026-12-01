/**
 * x402 payments through Tender's tender-swap scheme on Robinhood Chain. A Palisec account pays by signing a Permit2
 * witness transfer to Tender's settlement contract; the Safe's isValidSignature (its fallback handler) checks the
 * signature as a SafeMessage over the Permit2 digest, signed by two owners: the agent's key and Palisec's co-signer.
 * Pure functions only: shared by the API, the console and the tests.
 */
import { getAddress, hashTypedData, keccak256, toHex, type Address, type Hex } from "viem";

export const TENDER = {
  facilitator: "https://facilitator.paywithtender.com",
  settlement: "0x7A93fE8C092b1929d6FFe5085b3619B9071b97C4",
  permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
  usdg: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
} as const satisfies Record<string, string>;

/** Tender's witness types (its SDK's PERMIT2_WITNESS_TYPES): Permit2's permitWitnessTransferFrom with a Payment witness. */
export const PERMIT2_WITNESS_TYPES = {
  PermitWitnessTransferFrom: [
    { name: "permitted", type: "TokenPermissions" },
    { name: "spender", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "witness", type: "Payment" },
  ],
  TokenPermissions: [
    { name: "token", type: "address" },
    { name: "amount", type: "uint256" },
  ],
  Payment: [
    { name: "merchant", type: "address" },
    { name: "amountOut", type: "uint256" },
    { name: "fee", type: "uint256" },
    { name: "resource", type: "bytes32" },
  ],
} as const;

export const SAFE_MESSAGE_TYPES = { SafeMessage: [{ name: "message", type: "bytes" }] } as const;

/** The signed parts of a tender-swap payment, as Tender's payload carries them (amounts as decimal strings). */
export interface SwapPermit {
  permit: { permitted: { token: Address; amount: string }; nonce: string; deadline: string };
  payment: { merchant: Address; amountOut: string; fee: string; resource: Hex };
}

/** The resource hash Tender's witness carries: keccak256 of the URL's UTF-8 bytes. */
export const resourceHash = (url: string): Hex => keccak256(toHex(url));

export function permit2TypedData(chainId: number, permit2: Address, spender: Address, p: SwapPermit) {
  return {
    domain: { name: "Permit2", chainId, verifyingContract: getAddress(permit2) },
    types: PERMIT2_WITNESS_TYPES,
    primaryType: "PermitWitnessTransferFrom" as const,
    message: {
      permitted: { token: getAddress(p.permit.permitted.token), amount: BigInt(p.permit.permitted.amount) },
      spender: getAddress(spender),
      nonce: BigInt(p.permit.nonce),
      deadline: BigInt(p.permit.deadline),
      witness: { merchant: getAddress(p.payment.merchant), amountOut: BigInt(p.payment.amountOut), fee: BigInt(p.payment.fee), resource: p.payment.resource },
    },
  };
}

/** The EIP-712 digest Permit2 and the facilitator ask the Safe's isValidSignature about. */
export const permit2Digest = (chainId: number, permit2: Address, spender: Address, p: SwapPermit): Hex => hashTypedData(permit2TypedData(chainId, permit2, spender, p));

/** The SafeMessage every owner signs for that digest (the Safe's own EIP-712 domain: chain ID and the Safe). */
export function safeMessageTypedData(chainId: number, safe: Address, digest: Hex) {
  return { domain: { chainId, verifyingContract: getAddress(safe) }, types: SAFE_MESSAGE_TYPES, primaryType: "SafeMessage" as const, message: { message: digest } };
}

export const safeMessageHash = (chainId: number, safe: Address, digest: Hex): Hex => hashTypedData(safeMessageTypedData(chainId, safe, digest));
