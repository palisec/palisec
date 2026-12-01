import { idParam, requireAgent } from "@/server/access";
import { handle, ok } from "@/server/http";
import { approvedPaymentSignature } from "@/server/x402";

/** Palisec's signature for a payment that was allowed, or that a person approved, while it is still valid. */
export const POST = handle<RouteContext<"/api/v1/payments/x402/[id]/signature">>(async (req, ctx) => {
  const id = await idParam(ctx);
  const agent = await requireAgent(req, "operations:write");
  return ok(await approvedPaymentSignature(agent, id));
});
