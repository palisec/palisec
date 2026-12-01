"""x402 payments from a PALISEC smart account through Tender's tender-swap scheme (Robinhood Chain).

The account is a Safe, so it pays with an ERC-1271 signature: a Permit2 witness transfer to Tender's settlement
contract, signed as a SafeMessage by two owners, the agent's key and PALISEC's co-signer. PALISEC co-signs only after
the payment passes the account's policy, and the account's own isValidSignature, which the facilitator and Permit2
both call, enforces that decision. PALISEC computes the hashes, so this needs no extra packages::

    from eth_account import Account
    from palisec import Palisec
    from palisec.x402 import pay_x402

    acct = Account.from_key(agent_key)
    sign = lambda td: acct.sign_typed_data(full_message=td).signature.hex()
    async with Palisec(api_key) as palisec:
        result = await pay_x402(palisec, "https://api.example/data", account=safe, signer=acct.address, sign_typed_data=sign)
        print(result.status, result.body, result.transaction_hash)
"""

from __future__ import annotations

import asyncio
import base64
import json
import secrets
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Optional, Union

from .client import Palisec, _maybe_await
from .errors import PalisecDeniedError, PalisecError
from .models import Operation

TENDER_FACILITATOR = "https://facilitator.paywithtender.com"
TENDER_SETTLEMENT = "0x7A93fE8C092b1929d6FFe5085b3619B9071b97C4"
PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3"
USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"


class PalisecPaymentError(PalisecError):
    """A payment the API asked for that could not be made: no tender-swap option, a bad quote, a held payment."""

    def __init__(self, message: str, code: str = "PS_SDK_PAYMENT", operation: Optional[Operation] = None) -> None:
        super().__init__(message, code)
        self.operation = operation


@dataclass(frozen=True)
class X402Result:
    status: int
    headers: dict
    body: bytes
    operation: Optional[Operation]
    transaction_hash: Optional[str]


def _http(method: str, url: str, headers: dict, body: Optional[bytes], timeout: float) -> tuple[int, dict, bytes]:
    req = urllib.request.Request(url, data=body, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 - the caller's URL
            return r.status, {k.lower(): v for k, v in r.headers.items()}, r.read()
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in e.headers.items()}, e.read()


async def _fetch(method: str, url: str, headers: dict, body: Optional[bytes], timeout: float) -> tuple[int, dict, bytes]:
    return await asyncio.to_thread(_http, method, url, headers, body, timeout)


def _b64(obj: Any) -> str:
    return base64.b64encode(json.dumps(obj, separators=(",", ":")).encode()).decode()


def _normalize(sig: str) -> str:
    s = sig if sig.startswith("0x") else "0x" + sig
    if len(s) != 132:
        raise PalisecPaymentError("A signature must be 65 bytes of hex")
    v = int(s[130:132], 16)
    return (s[:130] + format(v + 27, "02x") if v in (0, 1) else s).lower()


def safe_signature(signatures: list[tuple[str, str]]) -> str:
    """The account's signature: (owner, signature) pairs sorted by owner address, concatenated (Safe's checkSignatures)."""
    ordered = sorted(signatures, key=lambda x: int(x[0], 16))
    return "0x" + "".join(_normalize(s)[2:] for _, s in ordered)


def safe_message_typed_data(chain_id: int, account: str, digest: str) -> dict:
    """The SafeMessage every owner signs for a Permit2 digest (for eth-account's sign_typed_data(full_message=...))."""
    return {
        "types": {
            "EIP712Domain": [{"name": "chainId", "type": "uint256"}, {"name": "verifyingContract", "type": "address"}],
            "SafeMessage": [{"name": "message", "type": "bytes"}],
        },
        "domain": {"chainId": chain_id, "verifyingContract": account},
        "primaryType": "SafeMessage",
        "message": {"message": digest},
    }


async def pay_x402(
    palisec: Palisec,
    url: str,
    *,
    account: str,
    signer: str,
    sign_typed_data: Callable[[dict], Union[str, Awaitable[str]]],
    pay_with: str = USDG,
    max_fee: int = 100_000,
    method: str = "GET",
    headers: Optional[dict] = None,
    body: Optional[bytes] = None,
    wait_for_approval: bool = False,
    approval_timeout: float = 900.0,
    timeout: float = 30.0,
) -> X402Result:
    """Requests ``url``; if the API answers 402 with a tender-swap option, pays it from ``account`` (the agent's Safe)
    with PALISEC in the loop and requests it again with the payment. ``signer`` is the agent key's address and
    ``sign_typed_data`` signs with it. Raises PalisecDeniedError when the policy refuses (nothing is paid)."""
    base_headers = dict(headers or {})
    status, h, raw = await _fetch(method, url, base_headers, body, timeout)
    if status != 402:
        return X402Result(status, h, raw, None, None)
    required = json.loads(base64.b64decode(h["payment-required"])) if "payment-required" in h else json.loads(raw)
    network = f"eip155:{palisec.chain_id}"
    req = next((a for a in required.get("accepts", []) if a.get("scheme") == "tender-swap" and a.get("network") == network), None)
    if req is None:
        raise PalisecPaymentError("The API offers no tender-swap payment on this network; a smart account pays through tender-swap.")
    extra = req.get("extra") or {}
    facilitator = str(extra.get("facilitator") or TENDER_FACILITATOR).rstrip("/")
    settlement = extra.get("settlement") or TENDER_SETTLEMENT
    permit2 = extra.get("permit2") or PERMIT2

    qs, _, qraw = await _fetch("POST", f"{facilitator}/quote", {"content-type": "application/json"}, json.dumps({"tokenIn": pay_with, "amount": req["amount"]}).encode(), timeout)
    quote = json.loads(qraw)
    if qs != 200 or quote.get("error"):
        raise PalisecPaymentError(f"Tender's quote failed: {quote.get('error', qs)}")
    if str(quote["settlement"]).lower() != str(settlement).lower():
        raise PalisecPaymentError("The quote names another settlement contract than the API.")
    if int(quote["fee"]) > max_fee:
        raise PalisecPaymentError(f"Tender's fee {quote['fee']} is above this client's fee cap.")

    deadline = int(time.time()) + min(int(req.get("maxTimeoutSeconds") or 300), 300)
    nonce = str(secrets.randbits(256))
    decided = await palisec.request_payment({
        "request_id": f"x402_{uuid.uuid4()}",
        "resource_url": required["resource"]["url"],
        "requirements": {"scheme": "tender-swap", "network": network, "amount": req["amount"], "asset": req["asset"], "pay_to": req["payTo"]},
        "permit": {"token": pay_with, "amount": quote["maxAmountIn"], "nonce": nonce, "deadline": deadline},
        "payment": {"merchant": req["payTo"], "amount_out": req["amount"], "fee": quote["fee"]},
        "spender": settlement,
        "permit2": permit2,
        "pay_with": pay_with,
    })
    op: Operation = decided["operation"]
    sig = decided["x402"]
    if op.decision == "DENY":
        raise PalisecDeniedError(op)
    if op.state == "pending_approval":
        if not wait_for_approval or op.operation_id is None:
            raise PalisecPaymentError("The payment is held for a person to approve.", "PS_HUMAN_001", op)
        op = await palisec.wait_for_approval(op.operation_id, timeout=approval_timeout)
        sig = await palisec.payment_signature(op.operation_id)  # type: ignore[arg-type]
    if not sig.get("palisec_signature") or not sig.get("palisec_signer"):
        raise PalisecPaymentError("PALISEC did not co-sign the payment.", "PS_AUTH_002", op)

    mine = await _maybe_await(sign_typed_data(safe_message_typed_data(palisec.chain_id, account, sig["permit2_digest"])))
    signature = safe_signature([(signer, str(mine)), (sig["palisec_signer"], sig["palisec_signature"])])
    payload = {
        "x402Version": 2,
        "resource": required["resource"],
        "accepted": req,
        "payload": {
            "payer": account,
            "permit": {"permitted": {"token": pay_with, "amount": quote["maxAmountIn"]}, "nonce": nonce, "deadline": str(deadline)},
            "payment": {"merchant": req["payTo"], "amountOut": req["amount"], "fee": quote["fee"], "resource": sig["resource"]},
            "signature": signature,
        },
    }
    status, h, raw = await _fetch(method, url, {**base_headers, "PAYMENT-SIGNATURE": _b64(payload)}, body, timeout)
    tx: Optional[str] = None
    if "payment-response" in h:
        try:
            settled = json.loads(base64.b64decode(h["payment-response"]))
            if settled.get("success") and isinstance(settled.get("transaction"), str) and len(settled["transaction"]) == 66:
                tx = settled["transaction"]
        except (ValueError, KeyError):
            tx = None
    if tx and op.operation_id:
        try:
            op = await palisec.record_payment_settlement(op.operation_id, tx)
        except PalisecError:
            pass
    return X402Result(status, h, raw, op, tx)


def permit2_approval_data(amount: int) -> str:
    """approve(Permit2, amount): the one approval payments need. PALISEC allows it up to the policy's cap."""
    return "0x095ea7b3" + PERMIT2[2:].lower().rjust(64, "0") + format(amount, "x").rjust(64, "0")
