/* supabase/functions/coupon/index.ts — a student enters a coupon code.
 *
 * POST ?action=check   { product, code }         → { code, price_php, discount_php, total_php }
 * POST ?action=redeem  { product, code, terms }  → { order_no }   only when the total is 0
 *
 * The caller is their verified token; every rule is in SQL (0031). Each check
 * counts as a try (20 an hour) so codes cannot be guessed.
 */

import { HttpError, json, withEnvelope } from "../_shared/http.ts";
import { requireUser } from "../_shared/auth.ts";
import { rpc } from "../_shared/rpc.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function coupon(req: Request): Promise<Response> {
  if (req.method !== "POST") throw new HttpError(405, "Use POST.");
  const uid = await requireUser(req);
  const action = new URL(req.url).searchParams.get("action") ?? "";
  if (action !== "check" && action !== "redeem") throw new HttpError("validation_failed", "Unknown action.");

  let body: Record<string, unknown>;
  try { body = await req.json() as Record<string, unknown>; } catch {
    throw new HttpError("validation_failed", "Body must be JSON.");
  }
  const product = String(body?.product ?? "");
  const code = typeof body?.code === "string" ? body.code.slice(0, 64) : "";
  if (!UUID.test(product)) throw new HttpError("validation_failed", "PRODUCT_NOT_FOUND", { reason: "PRODUCT_NOT_FOUND" });

  if (!await rpc<boolean>("coupon_try", { p_uid: uid })) {
    throw new HttpError("validation_failed", "TOO_MANY_TRIES", { reason: "TOO_MANY_TRIES" });
  }
  const result = action === "check"
    ? await rpc("coupon_quote", { p_uid: uid, p_product_id: product, p_code: code })
    : await rpc("redeem_coupon", { p_uid: uid, p_product_id: product, p_code: code, p_terms_accepted: body.terms === true });
  return json(result as Record<string, unknown>);
}

export const handler = withEnvelope(coupon);
// deno-lint-ignore no-explicit-any
(globalThis as any).Deno?.serve?.(handler);
