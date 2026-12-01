import { idParam, requireMember } from "@/server/access";
import { handle, ok, readJson } from "@/server/http";
import { recordOwnerSwap } from "@/server/owner-swap";
import { requestedChain } from "@/server/smart-accounts";

/** Records the transaction that executed a co-signed owner swap, then returns the account's binding status read again. */
export const POST = handle<RouteContext<"/api/v1/smart-accounts/[address]/owner-swap/[id]/executed">>(async (req, ctx) => {
  const m = await requireMember(req, "manage");
  const id = await idParam(ctx);
  const { address } = await ctx.params;
  return ok(await recordOwnerSwap(m, requestedChain(req), address, id, await readJson(req)));
});
