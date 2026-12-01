import { requireAgent } from "@/server/access";
import { usageHeaders } from "@/server/billing";
import { afterOperation } from "@/server/events";
import { BadRequest, handle, ok, readJson } from "@/server/http";
import { requestPayment } from "@/server/x402";

/**
 * x402 payments through Tender: the agent sends the Permit2 witness transfer it is about to sign and the 402
 * requirements it answers. Both engines decide it under the account's policy; on ALLOW the response carries Palisec's
 * signature over the account's SafeMessage for that exact Permit2 digest. An Idempotency-Key makes retries safe.
 */
export const POST = handle(async (req) => {
  const agent = await requireAgent(req, "operations:write");
  const key = req.headers.get("idempotency-key");
  if (key !== null && !/^[A-Za-z0-9_.:-]{1,128}$/.test(key)) throw new BadRequest("Idempotency-Key must be 1-128 characters of A-Z a-z 0-9 _ . : -");
  const { status, body, replayed, meter } = await requestPayment(agent, await readJson(req), key);
  afterOperation(agent.orgId, body as unknown as Record<string, unknown>, replayed, agent.chainId);
  return ok(body, { status, headers: { ...usageHeaders(meter), ...(replayed ? { "Idempotent-Replayed": "true" } : {}) } });
});
