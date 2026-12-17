/* supabase/functions/_shared/paymongo.mjs — PayMongo Checkout Sessions, pure parts.
 *
 * Everything here is free of I/O so node --test can cover it
 * (tests/paymongo.test.mjs); create-payment and paymongo-webhook do the fetches.
 *
 * Wire format (docs.paymongo.com, checked 2026-12):
 *   POST https://api.paymongo.com/v1/checkout_sessions, Basic auth with the
 *   secret key as username and an empty password. Amounts are in centavos.
 *   Response: data.id (cs_…), data.attributes.checkout_url.
 *
 *   Webhook header  Paymongo-Signature: t=<unix>,te=<hex>,li=<hex>
 *   signed string   `${t}.${rawBody}`, HMAC-SHA256 with the webhook secret
 *   (whsk_…); te is the test-mode signature, li the live-mode one, picked by
 *   the event's livemode. Deliveries are at least once: dedupe on data.id.
 *
 *   checkout_session.payment.paid carries the whole session at
 *   data.attributes.data: id (cs_…), attributes.metadata, reference_number and
 *   payments[] (id pay_…, attributes.amount in centavos, currency, status).
 */

export const PAYMONGO_API = 'https://api.paymongo.com/v1';

/** Our order methods → PayMongo payment_method_types. Maya is "paymaya" there. */
export const METHOD_TYPES = Object.freeze({ gcash: 'gcash', maya: 'paymaya', qrph: 'qrph' });

export const PAID_EVENT = 'checkout_session.payment.paid';

/** Webhook bodies are small; anything bigger is not PayMongo. */
export const MAX_WEBHOOK_BYTES = 1_000_000;

/** `Basic base64(secret:)` — PayMongo's auth header. */
export function basicAuth(secretKey) {
  return `Basic ${btoa(`${secretKey}:`)}`;
}

/** A key that looks like a PayMongo secret key, and which mode it is for. */
export function keyMode(secretKey) {
  const m = /^sk_(test|live)_[A-Za-z0-9]+$/.exec(String(secretKey ?? ''));
  return m ? m[1] : null;
}

/** Site origin with no trailing slash; null unless it is http(s). */
export function siteBase(value) {
  try {
    const u = new URL(String(value ?? ''));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** Where PayMongo sends the buyer back to after paying or cancelling. */
export function returnUrls(base, orderNo, productSlug) {
  const slug = /^[a-z0-9][a-z0-9-]{0,120}$/.test(String(productSlug ?? '')) ? productSlug : '';
  return {
    success: `${base}/enrolled?order=${encodeURIComponent(orderNo)}`,
    cancel: slug ? `${base}/checkout?product=${encodeURIComponent(slug)}&cancelled=1` : `${base}/catalog`,
  };
}

/**
 * The create-checkout-session body for one order. The price comes from the
 * order create_order wrote, never from the browser.
 * @param {{ order: {order_id:string, order_no:string, total_php:number, product_title:string},
 *           method: 'gcash'|'maya'|'qrph', successUrl: string, cancelUrl: string }} p
 */
export function checkoutSessionBody({ order, method, successUrl, cancelUrl }) {
  const type = METHOD_TYPES[method];
  if (!type) throw new Error(`unsupported method ${method}`);
  const centavos = Math.round(Number(order.total_php) * 100);
  if (!Number.isInteger(centavos) || centavos < 100) throw new Error('order total must be at least PHP 1');
  const name = String(order.product_title || 'ArkiPrep course').slice(0, 255);
  return {
    data: {
      attributes: {
        line_items: [{ name, amount: centavos, currency: 'PHP', quantity: 1 }],
        payment_method_types: [type],
        success_url: successUrl,
        cancel_url: cancelUrl,
        reference_number: order.order_no,
        description: `ArkiPrep order ${order.order_no}`,
        // PayMongo keeps metadata values as strings only.
        metadata: { order_id: String(order.order_id), order_no: String(order.order_no) },
        send_email_receipt: false,
        show_description: true,
        show_line_items: true,
      },
    },
  };
}

/** The session id and hosted page URL from a create response, or null. */
export function readCheckoutSession(body) {
  const id = body?.data?.id;
  const url = body?.data?.attributes?.checkout_url;
  if (typeof id !== 'string' || !/^cs_[A-Za-z0-9]+$/.test(id)) return null;
  if (typeof url !== 'string' || !url.startsWith('https://')) return null;
  return { id, url };
}

/** First error detail PayMongo returned, safe to log (no keys in it). */
export function paymongoErrorDetail(body) {
  const e = Array.isArray(body?.errors) ? body.errors[0] : null;
  return e ? `${e.code ?? ''} ${e.detail ?? ''}`.trim().slice(0, 300) : '';
}

/** Parse `t=…,te=…,li=…`. Missing parts come back as ''. */
export function parseSignatureHeader(header) {
  const out = { t: '', te: '', li: '' };
  for (const part of String(header ?? '').split(',')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k in out) out[k] = part.slice(i + 1).trim();
  }
  return out;
}

async function hmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Compare two hex strings without an early exit. */
function sameHex(a, b) {
  const x = String(a).toLowerCase();
  const y = String(b).toLowerCase();
  if (x.length !== y.length || x.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

/**
 * True when `header` is PayMongo's signature of exactly `rawBody`.
 * `livemode` picks the live (li) or test (te) signature; the other one is
 * never accepted in its place.
 */
export async function verifySignature({ header, rawBody, secret, livemode }) {
  if (!secret || typeof rawBody !== 'string') return false;
  const { t, te, li } = parseSignatureHeader(header);
  if (!/^\d{1,12}$/.test(t)) return false;
  const given = livemode === true ? li : te;
  if (!/^[0-9a-fA-F]{64}$/.test(given)) return false;
  return sameHex(given, await hmacHex(secret, `${t}.${rawBody}`));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The parts of a webhook event we act on. Unknown shapes give nulls rather
 * than throwing, so the caller can still answer 200 and keep the event.
 */
export function readEvent(event) {
  const attrs = event?.data?.attributes ?? {};
  const session = attrs.data ?? {};
  const s = session.attributes ?? {};
  const payments = Array.isArray(s.payments) ? s.payments : [];
  const paid = payments.find((p) => p?.attributes?.status === 'paid') ?? null;
  const orderId = typeof s.metadata?.order_id === 'string' && UUID.test(s.metadata.order_id) ? s.metadata.order_id : null;
  const amount = Number(paid?.attributes?.amount);
  return {
    eventId: typeof event?.data?.id === 'string' ? event.data.id : null,
    type: typeof attrs.type === 'string' ? attrs.type : null,
    livemode: attrs.livemode === true,
    sessionId: typeof session.id === 'string' ? session.id : null,
    orderId,
    orderNo: typeof s.reference_number === 'string' ? s.reference_number : null,
    payment: paid ? {
      id: typeof paid.id === 'string' ? paid.id : null,
      amountPhp: Number.isFinite(amount) ? amount / 100 : null,
      currency: typeof paid.attributes.currency === 'string' ? paid.attributes.currency : null,
    } : null,
  };
}
