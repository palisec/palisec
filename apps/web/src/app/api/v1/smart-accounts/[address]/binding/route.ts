import { requireMember } from "@/server/access";
import { handle, ok } from "@/server/http";
import { bindingStatus } from "@/server/owner-swap";
import { requestedChain } from "@/server/smart-accounts";

/** Making an account fully bound: who can sign without Palisec, the treasury lock, and the delay a timelock needs (?chain_id=). */
export const GET = handle<RouteContext<"/api/v1/smart-accounts/[address]/binding">>(async (req, ctx) => {
  const m = await requireMember(req, "read");
  const { address } = await ctx.params;
  return ok(await bindingStatus(m, requestedChain(req), address));
});
