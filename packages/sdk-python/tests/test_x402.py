import asyncio
import base64
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from palisec import Palisec, PalisecDeniedError  # noqa: E402
import palisec.x402 as x402  # noqa: E402

KEY = "ps_live_" + "ab" * 24
SAFE = "0x723E34aa07955A23C224Bcd47bF2FB1D1e54C529"
MERCHANT = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd"
AGENT = "0x2000000000000000000000000000000000000000"
COSIGNER = "0x1000000000000000000000000000000000000000"
URL = "https://api.example.test/gas"
OP_ID = "11111111-2222-3333-4444-555555555555"
DIGEST = "0x" + "ee" * 32
RESOURCE = "0x" + "aa" * 32

REQUIRED = {
    "x402Version": 2,
    "resource": {"url": URL},
    "accepts": [{"scheme": "tender-swap", "network": "eip155:4663", "amount": "10000", "asset": x402.USDG, "payTo": MERCHANT, "maxTimeoutSeconds": 300, "extra": {"facilitator": x402.TENDER_FACILITATOR, "settlement": x402.TENDER_SETTLEMENT, "permit2": x402.PERMIT2}}],
}


def b64(o):
    return base64.b64encode(json.dumps(o).encode()).decode()


def decision(allowed=True):
    return {
        "operation_id": OP_ID, "request_id": "r", "decision": "ALLOW" if allowed else "DENY", "state": "authorized" if allowed else "denied",
        "reason_code": None if allowed else "PS_PAY_004", "message": "", "retryable": False, "policy_id": "p", "policy_version": 1,
        "authorization_id": None, "expires_at": None, "checks": [], "dry_run": False,
        "x402": {"resource": RESOURCE, "permit2_digest": DIGEST, "safe_message_hash": "0x" + "11" * 32, "palisec_signer": COSIGNER if allowed else None, "palisec_signature": ("0x" + "22" * 64 + "1c") if allowed else None},
    }


class Palisec402(unittest.TestCase):
    def run_pay(self, allowed=True):
        calls = {"palisec": [], "paid": None, "signed": None}

        async def palisec_transport(method, url, headers, body, timeout):
            calls["palisec"].append({"url": url, "body": json.loads(body) if body else None})
            if url.endswith("/payments/x402"):
                return 200, json.dumps(decision(allowed))
            return 200, json.dumps({**decision(), "transaction_hash": "0x" + "cd" * 32})

        async def fake_fetch(method, url, headers, body, timeout):
            if url == URL and "PAYMENT-SIGNATURE" not in headers:
                return 402, {"payment-required": b64(REQUIRED)}, b"{}"
            if url == URL:
                calls["paid"] = json.loads(base64.b64decode(headers["PAYMENT-SIGNATURE"]))
                return 200, {"payment-response": b64({"success": True, "transaction": "0x" + "cd" * 32})}, b'{"gas":"ok"}'
            return 200, {}, json.dumps({"fee": "2000", "maxAmountIn": "12000", "settlement": x402.TENDER_SETTLEMENT}).encode()

        def sign(td):
            calls["signed"] = td
            return "0x" + "11" * 64 + "00"

        x402._fetch, original = fake_fetch, x402._fetch
        try:
            p = Palisec(KEY, transport=palisec_transport)
            result = asyncio.run(x402.pay_x402(p, URL, account=SAFE, signer=AGENT, sign_typed_data=sign))
        finally:
            x402._fetch = original
        return result, calls

    def test_pays_with_both_owner_signatures_after_palisec_allows(self):
        result, calls = self.run_pay()
        self.assertEqual(result.status, 200)
        self.assertEqual(result.transaction_hash, "0x" + "cd" * 32)
        asked = calls["palisec"][0]["body"]
        self.assertEqual(asked["requirements"]["scheme"], "tender-swap")
        self.assertEqual(asked["permit"]["amount"], "12000")
        self.assertNotIn("resource", asked["payment"])  # PALISEC computes it from resource_url
        self.assertEqual(calls["signed"]["message"]["message"], DIGEST)
        self.assertEqual(calls["signed"]["domain"]["verifyingContract"], SAFE)
        paid = calls["paid"]["payload"]
        self.assertEqual(paid["payer"], SAFE)
        self.assertEqual(paid["payment"]["resource"], RESOURCE)
        # Sorted by owner address: the co-signer (0x10…) first, then the agent (0x20…), with v normalized.
        self.assertEqual(paid["signature"], "0x" + "22" * 64 + "1c" + "11" * 64 + "1b")
        self.assertTrue(calls["palisec"][-1]["url"].endswith(f"/payments/x402/{OP_ID}/settled"))

    def test_a_refusal_raises_and_pays_nothing(self):
        with self.assertRaises(PalisecDeniedError):
            self.run_pay(allowed=False)

    def test_permit2_approval_data(self):
        self.assertEqual(x402.permit2_approval_data(1_000_000), "0x095ea7b3" + "0" * 24 + "000000000022d473030f116ddee9f6b43ac78ba3" + "0" * 59 + "f4240")


if __name__ == "__main__":
    unittest.main()
