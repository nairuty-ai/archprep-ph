/* supabase/functions/create-payment/index.ts — start a PayMongo payment.
 *
 * POST { product, slug, method, coupon?, ref?, terms }  →  { order_no, checkout_url, total_php }
 *
 *   1. requireUser        the buyer is the verified token, never the body
 *   2. payment_gate       until the head admin opens online payment, and
 *                         always while a TEST key is installed, only admins
 *                         may pay (0035): PAYMENTS_CLOSED / PAYMENTS_TEST_ONLY
 *   3. create_order       SQL decides price, coupon, referrer and refuses
 *                         ALREADY_OWNED, SIGNUP_INCOMPLETE, … (0031)
 *   4. checkout session   PayMongo hosted page for that order total and the
 *                         one method the buyer chose
 *   5. attach_checkout    stores the session id, order → awaiting_payment
 *
 * If PayMongo refuses or times out, fail_order gives any coupon back and the
 * buyer can simply try again. Payment is confirmed only by the webhook
 * (paymongo-webhook); the success redirect unlocks nothing by itself.
 *
 * Secrets: PAYMONGO_SECRET_KEY (sk_test_… or sk_live_…). Return links go to
 * SITE_BASE_URL, or else to the caller's origin when it is an allowed one.
 */

import { HttpError, configMissing, json, withEnvelope } from "../_shared/http.ts";
import { requireUser } from "../_shared/auth.ts";
import { rpc } from "../_shared/rpc.ts";
import { CORS_ORIGIN_ENV_NAME, isOriginAllowed, parseAllowedOrigins } from "../_shared/cors.mjs";
import {
  PAYMONGO_API, METHOD_TYPES, basicAuth, checkoutSessionBody, keyMode,
  paymongoErrorDetail, readCheckoutSession, returnUrls, siteBase,
} from "../_shared/paymongo.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAYMONGO_TIMEOUT_MS = 15_000;

function env(name: string): string | undefined {
  try {
    // deno-lint-ignore no-explicit-any
    const value = (globalThis as any).Deno?.env?.get(name);
    return typeof value === "string" && value !== "" ? value : undefined;
  } catch {
    return undefined;
  }
}

type Order = { order_id: string; order_no: string; total_php: number; product_title: string };

function returnBase(req: Request): string {
  const configured = siteBase(env("SITE_BASE_URL"));
  if (configured) return configured;
  const origin = req.headers.get("origin");
  if (origin && isOriginAllowed(origin, parseAllowedOrigins(env(CORS_ORIGIN_ENV_NAME)))) {
    const base = siteBase(origin);
    if (base) return base;
  }
  throw configMissing("SITE_BASE_URL");
}

async function createPayment(req: Request): Promise<Response> {
  if (req.method !== "POST") throw new HttpError(405, "Use POST.");
  const uid = await requireUser(req);

  const secret = env("PAYMONGO_SECRET_KEY");
  if (!secret || !keyMode(secret)) throw configMissing("PAYMONGO_SECRET_KEY");
  const base = returnBase(req);

  let body: Record<string, unknown>;
  try { body = await req.json() as Record<string, unknown>; } catch {
    throw new HttpError("validation_failed", "Body must be JSON.");
  }
  const product = String(body?.product ?? "");
  const method = String(body?.method ?? "") as "gcash" | "maya" | "qrph";
  if (!UUID.test(product)) throw new HttpError("validation_failed", "PRODUCT_NOT_FOUND", { reason: "PRODUCT_NOT_FOUND" });
  if (!(method in METHOD_TYPES)) throw new HttpError("validation_failed", "METHOD_INVALID", { reason: "METHOD_INVALID" });
  const coupon = typeof body.coupon === "string" ? body.coupon.slice(0, 64) : null;
  const ref = typeof body.ref === "string" ? body.ref.slice(0, 64) : null;

  await rpc("payment_gate", { p_uid: uid, p_test_key: keyMode(secret) === "test" });

  const order = await rpc<Order>("create_order", {
    p_uid: uid, p_product_id: product, p_method: method,
    p_coupon_code: coupon, p_ref_code: ref, p_terms_accepted: body.terms === true,
  });

  const urls = returnUrls(base, order.order_no, body.slug);
  let session: { id: string; url: string } | null = null;
  let detail = "";
  try {
    const res = await fetch(`${PAYMONGO_API}/checkout_sessions`, {
      method: "POST",
      headers: { authorization: basicAuth(secret), "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(checkoutSessionBody({ order, method, successUrl: urls.success, cancelUrl: urls.cancel })),
      signal: AbortSignal.timeout(PAYMONGO_TIMEOUT_MS),
    });
    const out = await res.json().catch(() => null);
    session = res.ok ? readCheckoutSession(out) : null;
    if (!session) detail = `${res.status} ${paymongoErrorDetail(out)}`;
  } catch (error) {
    detail = error instanceof Error ? error.name : "fetch failed";
  }

  if (!session) {
    console.error("paymongo checkout_sessions failed", order.order_no, detail);
    await rpc("fail_order", { p_order_id: order.order_id, p_reason: "paymongo_checkout_failed" }).catch(() => {});
    throw new HttpError("upstream_failed", "Payment could not be started. Please try again in a minute.");
  }

  await rpc("attach_checkout", { p_order_id: order.order_id, p_provider_ref: session.id, p_checkout_url: session.url });
  return json({ order_no: order.order_no, checkout_url: session.url, total_php: order.total_php });
}

export const handler = withEnvelope(createPayment);
// deno-lint-ignore no-explicit-any
(globalThis as any).Deno?.serve?.(handler);
