/* supabase/functions/paymongo-webhook/index.ts — PayMongo tells us a payment happened.
 *
 * The only thing that unlocks a paid course. verify_jwt is off (PayMongo has no
 * Supabase token); the Paymongo-Signature header is the authentication.
 *
 *   1. raw body           read as text first: the signature covers these bytes
 *   2. signature          HMAC-SHA256 with PAYMONGO_WEBHOOK_SECRET; wrong → 401
 *   3. claim              claim_payment_event (0035): stored once, by event id;
 *                         a duplicate that already finished → 200, nothing done
 *   4. apply              checkout_session.payment.paid → apply_payment_paid,
 *                         which checks amount and currency against the order
 *                         and fulfils it, or puts it on hold with an incident
 *   5. finish             finish_payment_event records the outcome
 *
 * Any other event type is stored and answered 200. A database failure answers
 * 500 so PayMongo retries; the claim lets that retry through.
 */

import { HttpError, configMissing, json, withEnvelope } from "../_shared/http.ts";
import { rpc } from "../_shared/rpc.ts";
import { MAX_WEBHOOK_BYTES, PAID_EVENT, readEvent, verifySignature } from "../_shared/paymongo.mjs";

function env(name: string): string | undefined {
  try {
    // deno-lint-ignore no-explicit-any
    const value = (globalThis as any).Deno?.env?.get(name);
    return typeof value === "string" && value !== "" ? value : undefined;
  } catch {
    return undefined;
  }
}

async function webhook(req: Request): Promise<Response> {
  if (req.method !== "POST") throw new HttpError(405, "Use POST.");
  const secret = env("PAYMONGO_WEBHOOK_SECRET");
  if (!secret) throw configMissing("PAYMONGO_WEBHOOK_SECRET");

  const raw = await req.text();
  if (raw.length > MAX_WEBHOOK_BYTES) throw new HttpError(413, "Too large.");
  let event: unknown;
  try { event = JSON.parse(raw); } catch { throw new HttpError(400, "Body must be JSON."); }

  const e = readEvent(event);
  const signed = await verifySignature({
    header: req.headers.get("paymongo-signature"), rawBody: raw, secret, livemode: e.livemode,
  });
  if (!signed) {
    console.warn("paymongo webhook: bad signature", e.eventId, e.type);
    throw new HttpError(401, "Bad signature.");
  }
  if (!e.eventId) throw new HttpError(400, "No event id.");

  const claim = await rpc<{ claim: boolean; order_id: string | null }>("claim_payment_event", {
    p_event_id: e.eventId, p_type: e.type, p_payload: event,
    p_session_id: e.sessionId, p_order_id: e.orderId,
  });
  if (!claim.claim) return json({ received: true, duplicate: true });

  let outcome = "ignored";
  if (e.type === PAID_EVENT) {
    if (!e.payment) {
      outcome = "no_paid_payment";
    } else {
      const result = await rpc<{ outcome?: string }>("apply_payment_paid", {
        p_order_id: claim.order_id, p_amount_php: e.payment.amountPhp, p_currency: e.payment.currency,
        p_provider_payment_id: e.payment.id, p_payload: event,
      });
      outcome = String(result?.outcome ?? "applied");
    }
  }
  await rpc("finish_payment_event", { p_event_id: e.eventId, p_outcome: outcome });
  console.log("paymongo webhook", e.eventId, e.type, e.orderNo, outcome);
  return json({ received: true, outcome });
}

export const handler = withEnvelope(webhook);
// deno-lint-ignore no-explicit-any
(globalThis as any).Deno?.serve?.(handler);
