import { requireMember } from "@/server/access";
import { afterOperation } from "@/server/events";
import { handle, ok, readJson } from "@/server/http";
import { requestOwnerSwap } from "@/server/owner-swap";
import { requestedChain } from "@/server/smart-accounts";

/**
 * Making an account fully bound: decides swapOwner(recovery key → timelock) under the account's policy and, on ALLOW,
 * returns Palisec's signature over that one Safe transaction. Body: old_owner, new_owner, timelock_deploy_tx, confirm.
 */
export const POST = handle<RouteContext<"/api/v1/smart-accounts/[address]/owner-swap">>(async (req, ctx) => {
  const m = await requireMember(req, "manage");
  const { address } = await ctx.params;
  const r = await requestOwnerSwap(m, requestedChain(req), address, await readJson(req));
  const chainId = requestedChain(req);
  afterOperation(m.orgId, r as unknown as Record<string, unknown>, false, chainId);
  return ok(r);
});
