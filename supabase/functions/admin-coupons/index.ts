/* supabase/functions/admin-coupons/index.ts — coupon codes, head admin only.
 *
 * GET  ?action=list
 * POST ?action=save    { id?, data: { code, percent, usage_limit, expires_on, emails } }
 * POST ?action=active  { id, active }
 * POST ?action=delete  { id }
 *
 * The head-admin rule and all validation are in SQL (0031).
 */

import { HttpError, json, withEnvelope } from "../_shared/http.ts";
import { requireAdmin } from "../_shared/admin.ts";
import { rpc } from "../_shared/rpc.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function couponId(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new HttpError("validation_failed", "Pick a coupon first.");
  return value;
}

async function adminCoupons(req: Request): Promise<Response> {
  const uid = await requireAdmin(req);
  const action = new URL(req.url).searchParams.get("action") ?? "";

  if (req.method === "GET" && action === "list") {
    return json({ coupons: await rpc("admin_coupons_list", { p_admin: uid }) });
  }
  if (req.method !== "POST") throw new HttpError("validation_failed", "Unknown action.");
  let body: Record<string, unknown>;
  try { body = await req.json() as Record<string, unknown>; } catch {
    throw new HttpError("validation_failed", "Send a JSON body.");
  }
  switch (action) {
    case "save":
      return json(await rpc("admin_coupon_save", {
        p_admin: uid, p_id: body.id ? couponId(body.id) : null, p_data: body.data ?? {},
      }) as Record<string, unknown>);
    case "active":
      return json(await rpc("admin_coupon_active", {
        p_admin: uid, p_id: couponId(body.id), p_active: body.active === true,
      }) as Record<string, unknown>);
    case "delete":
      return json(await rpc("admin_coupon_delete", { p_admin: uid, p_id: couponId(body.id) }) as Record<string, unknown>);
    default:
      throw new HttpError("validation_failed", "Unknown action.");
  }
}

export const handler = withEnvelope(adminCoupons);
// deno-lint-ignore no-explicit-any
(globalThis as any).Deno?.serve?.(handler);
