import { idParam, requireAgent } from "@/server/access";
import { handle, ok, readJson } from "@/server/http";
import { recordSettlement } from "@/server/x402";

/** Records the facilitator's settlement transaction for a co-signed payment, once the chain shows it. Body: transaction_hash. */
export const POST = handle<RouteContext<"/api/v1/payments/x402/[id]/settled">>(async (req, ctx) => {
  const id = await idParam(ctx);
  const agent = await requireAgent(req, "operations:write");
  return ok(await recordSettlement(agent, id, await readJson(req)));
});
