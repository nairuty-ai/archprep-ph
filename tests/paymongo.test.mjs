/* PayMongo adapter (supabase/functions/_shared/paymongo.mjs): request body,
 * webhook signature and event reading. Signatures are computed here with
 * node:crypto, independently of the module's WebCrypto code. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  METHOD_TYPES, PAID_EVENT, basicAuth, checkoutSessionBody, keyMode, parseSignatureHeader,
  readCheckoutSession, readEvent, returnUrls, siteBase, verifySignature,
} from '../supabase/functions/_shared/paymongo.mjs';

const ORDER = { order_id: '6f1c2a4e-1b2c-4d5e-8f90-0123456789ab', order_no: 'AP-20042', total_php: 49, product_title: 'History of Architecture · Module 2' };
const SECRET = 'whsk_testSecret123';
const sign = (t, raw, secret = SECRET) => createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');

/** A checkout_session.payment.paid event shaped like PayMongo's documented sample. */
function paidEvent({ livemode = false, amount = 4900, currency = 'PHP', status = 'paid', orderId = ORDER.order_id } = {}) {
  return {
    data: {
      id: 'evt_9xYz', type: 'event',
      attributes: {
        type: PAID_EVENT, livemode, created_at: 1797400000,
        data: {
          id: 'cs_abc123', type: 'checkout_session',
          attributes: {
            reference_number: ORDER.order_no, status: 'active',
            metadata: { order_id: orderId, order_no: ORDER.order_no },
            payments: [
              { id: 'pay_failed1', type: 'payment', attributes: { amount, currency, status: 'failed' } },
              { id: 'pay_ok1', type: 'payment', attributes: { amount, currency, status, source: { type: 'gcash' } } },
            ],
          },
        },
      },
    },
  };
}

test('methods map to PayMongo names (Maya is paymaya)', () => {
  assert.deepEqual(METHOD_TYPES, { gcash: 'gcash', maya: 'paymaya', qrph: 'qrph' });
});

test('checkout body: centavos, one method, order reference and string metadata', () => {
  const body = checkoutSessionBody({ order: ORDER, method: 'maya', successUrl: 'https://s/ok', cancelUrl: 'https://s/no' });
  const a = body.data.attributes;
  assert.deepEqual(a.line_items, [{ name: ORDER.product_title, amount: 4900, currency: 'PHP', quantity: 1 }]);
  assert.deepEqual(a.payment_method_types, ['paymaya']);
  assert.equal(a.reference_number, 'AP-20042');
  assert.equal(a.success_url, 'https://s/ok');
  assert.equal(a.cancel_url, 'https://s/no');
  assert.deepEqual(a.metadata, { order_id: ORDER.order_id, order_no: 'AP-20042' });
  for (const v of Object.values(a.metadata)) assert.equal(typeof v, 'string');
});

test('checkout body refuses bank/coupon methods and totals under PHP 1', () => {
  assert.throws(() => checkoutSessionBody({ order: ORDER, method: 'bank', successUrl: 'x', cancelUrl: 'y' }));
  assert.throws(() => checkoutSessionBody({ order: ORDER, method: 'coupon', successUrl: 'x', cancelUrl: 'y' }));
  assert.throws(() => checkoutSessionBody({ order: { ...ORDER, total_php: 0 }, method: 'gcash', successUrl: 'x', cancelUrl: 'y' }));
  assert.equal(checkoutSessionBody({ order: { ...ORDER, total_php: 44.5 }, method: 'gcash', successUrl: 'x', cancelUrl: 'y' })
    .data.attributes.line_items[0].amount, 4450);
});

test('basic auth is the secret key with an empty password', () => {
  assert.equal(basicAuth('sk_test_abc'), `Basic ${Buffer.from('sk_test_abc:').toString('base64')}`);
});

test('keyMode tells test and live keys apart and rejects anything else', () => {
  assert.equal(keyMode('sk_test_AbC123'), 'test');
  assert.equal(keyMode('sk_live_AbC123'), 'live');
  for (const bad of ['pk_test_AbC', 'sk_test_', '', null, 'whsk_abc', 'sk_test_abc def']) assert.equal(keyMode(bad), null);
});

test('return links: enrolled page with the order, cancel back to checkout', () => {
  assert.equal(siteBase('https://arkiprep.ph/some/path?x=1'), 'https://arkiprep.ph');
  assert.equal(siteBase('javascript:alert(1)'), null);
  assert.equal(siteBase(undefined), null);
  const u = returnUrls('https://arkiprep.ph', 'AP-20042', 'history-of-architecture-module-2-reviewer');
  assert.equal(u.success, 'https://arkiprep.ph/enrolled?order=AP-20042');
  assert.equal(u.cancel, 'https://arkiprep.ph/checkout?product=history-of-architecture-module-2-reviewer&cancelled=1');
  // An odd slug from the browser cannot inject anything into the cancel link.
  assert.equal(returnUrls('https://arkiprep.ph', 'AP-1', '"><script>').cancel, 'https://arkiprep.ph/catalog');
});

test('readCheckoutSession takes the cs_ id and https checkout_url only', () => {
  assert.deepEqual(readCheckoutSession({ data: { id: 'cs_X1', attributes: { checkout_url: 'https://checkout.paymongo.com/cs_X1_client#k' } } }),
    { id: 'cs_X1', url: 'https://checkout.paymongo.com/cs_X1_client#k' });
  assert.equal(readCheckoutSession({ data: { id: 'cs_X1', attributes: { checkout_url: 'http://evil' } } }), null);
  assert.equal(readCheckoutSession({ data: { id: 'pi_1', attributes: { checkout_url: 'https://x' } } }), null);
  assert.equal(readCheckoutSession(null), null);
});

test('signature header parsing tolerates spaces and missing parts', () => {
  assert.deepEqual(parseSignatureHeader('t=1, te=ab ,li='), { t: '1', te: 'ab', li: '' });
  assert.deepEqual(parseSignatureHeader(undefined), { t: '', te: '', li: '' });
});

test('a test-mode event verifies with te, over the exact raw body', async () => {
  const raw = JSON.stringify(paidEvent());
  const header = `t=1797400000,te=${sign(1797400000, raw)},li=`;
  assert.equal(await verifySignature({ header, rawBody: raw, secret: SECRET, livemode: false }), true);
});

test('a live event verifies with li, and a te signature is not accepted for it', async () => {
  const raw = JSON.stringify(paidEvent({ livemode: true }));
  const sig = sign(1797400001, raw);
  assert.equal(await verifySignature({ header: `t=1797400001,te=,li=${sig}`, rawBody: raw, secret: SECRET, livemode: true }), true);
  assert.equal(await verifySignature({ header: `t=1797400001,te=${sig},li=`, rawBody: raw, secret: SECRET, livemode: true }), false);
});

test('forged, tampered, re-timed and missing signatures are refused', async () => {
  const raw = JSON.stringify(paidEvent());
  const good = sign(1797400000, raw);
  const cases = [
    [`t=1797400000,te=${sign(1797400000, raw, 'whsk_wrong')},li=`, raw],      // wrong secret
    [`t=1797400000,te=${good},li=`, raw.replace('4900', '100')],              // body changed
    [`t=1797400099,te=${good},li=`, raw],                                    // timestamp changed
    [`te=${good},li=`, raw],                                                 // no timestamp
    ['', raw], [null, raw],                                                  // no header
    [`t=1797400000,te=${good.slice(0, 63)},li=`, raw],                       // truncated
  ];
  for (const [header, body] of cases) {
    assert.equal(await verifySignature({ header, rawBody: body, secret: SECRET, livemode: false }), false, String(header));
  }
  assert.equal(await verifySignature({ header: `t=1797400000,te=${good},li=`, rawBody: raw, secret: '', livemode: false }), false);
  // Upper-case hex of the right signature is still the right signature.
  assert.equal(await verifySignature({ header: `t=1797400000,te=${good.toUpperCase()},li=`, rawBody: raw, secret: SECRET, livemode: false }), true);
});

test('readEvent picks the paid payment, converts centavos and reads the order', () => {
  const e = readEvent(paidEvent());
  assert.deepEqual(e, {
    eventId: 'evt_9xYz', type: PAID_EVENT, livemode: false, sessionId: 'cs_abc123',
    orderId: ORDER.order_id, orderNo: 'AP-20042',
    payment: { id: 'pay_ok1', amountPhp: 49, currency: 'PHP' },
  });
  assert.equal(readEvent(paidEvent({ amount: 4450 })).payment.amountPhp, 44.5);
});

test('readEvent: no paid payment, bad order id and junk give nulls instead of throwing', () => {
  assert.equal(readEvent(paidEvent({ status: 'failed' })).payment, null);
  assert.equal(readEvent(paidEvent({ orderId: "1; drop table orders" })).orderId, null);
  for (const junk of [null, {}, { data: null }, { data: { attributes: { data: { attributes: { payments: 'x' } } } } }]) {
    const e = readEvent(junk);
    assert.equal(e.eventId, null);
    assert.equal(e.payment, null);
  }
});
