// tests/edge/payments.deno.ts — run the real create-payment and
// paymongo-webhook handlers in Deno with the network faked (Supabase auth,
// PostgREST RPCs, the PayMongo API). No keys, no database, no money.
//
//   npm run test:edge        (npx deno@2 run -A tests/edge/payments.deno.ts)
const ROOT = new URL("../../supabase/functions", import.meta.url).href;
const env: Record<string, string> = {
  SUPABASE_URL: "https://proj.supabase.test", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "service",
  PAYMONGO_SECRET_KEY: "sk_test_Sim123", SUPABASE_JWT_SECRET: "sim-jwt-secret-at-least-32-characters-long", PAYMONGO_WEBHOOK_SECRET: "whsk_sim", CORS_ALLOWED_ORIGINS: "https://arkiprep.test",
};
const realGet = Deno.env.get.bind(Deno.env);
Deno.env.get = (k: string) => env[k] ?? realGet(k);
// deno-lint-ignore no-explicit-any
(Deno as any).serve = () => ({});

type Call = { url: string; body: any; headers: Headers };
let calls: Call[] = [];
let routes: Record<string, (c: Call) => Response> = {};
const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input: any, init: any = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  const body = init.body ? JSON.parse(init.body) : null;
  const c = { url, body, headers: new Headers(init.headers) };
  calls.push(c);
  for (const [k, fn] of Object.entries(routes)) if (url.includes(k)) return fn(c);
  return j({ message: "no route " + url }, 500);
};
const rpcCalls = () => calls.filter((c) => c.url.includes("/rpc/")).map((c) => c.url.split("/rpc/")[1]);
let fails = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(ok ? "PASS" : "FAIL", name, ok ? "" : detail); if (!ok) fails++; };

const ORDER = { order_id: "6f1c2a4e-1b2c-4d5e-8f90-0123456789ab", order_no: "AP-20077", total_php: 44, product_title: "Module 2", status: "created" };
const base = {
  "/auth/v1/user": () => j({ id: "11111111-2222-3333-4444-555555555555", email: "s@test.ph" }),
  "/rpc/payment_gate": () => j(null),
  "/rpc/create_order": () => j(ORDER),
  "/rpc/attach_checkout": () => j(true),
  "/rpc/fail_order": () => j({ ok: true }),
};
const b64u = (b: Uint8Array | string) => btoa(typeof b === "string" ? b : String.fromCharCode(...b)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
async function mintToken() {
  const head = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64u(JSON.stringify({ iss: "https://proj.supabase.test/auth/v1", sub: "11111111-2222-3333-4444-555555555555", aud: "authenticated", role: "authenticated", email: "s@test.ph", exp: Math.floor(Date.now() / 1000) + 3600 }));
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.SUPABASE_JWT_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${head}.${body}.${b64u(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${head}.${body}`))))}`;
}
const TOKEN = await mintToken();
const pay = (product = "8db31ac6-9dd4-485b-a342-570e4ba62116", extra: Record<string, unknown> = {}) =>
  new Request("https://proj.supabase.test/functions/v1/create-payment", {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, origin: "https://arkiprep.test", "content-type": "application/json" },
    body: JSON.stringify({ product, slug: "history-of-architecture-module-2-reviewer", method: "maya", coupon: "ALE2027", ref: "ABC123", terms: true, ...extra }),
  });

const { handler: createPayment } = await import(`${ROOT}/create-payment/index.ts`);

// 1. happy path
calls = []; routes = { ...base, "api.paymongo.com/v1/checkout_sessions": () => j({ data: { id: "cs_sim1", attributes: { checkout_url: "https://checkout.paymongo.com/cs_sim1#k" } } }) };
let res = await createPayment(pay());
let out = await res.json();
check("create-payment 200 with checkout_url", res.status === 200 && out.checkout_url === "https://checkout.paymongo.com/cs_sim1#k" && out.order_no === "AP-20077", JSON.stringify(out));
const co = calls.find((c) => c.url.includes("/rpc/create_order"))!;
check("create_order gets uid from the token, not the body", co.body.p_uid === "11111111-2222-3333-4444-555555555555" && co.body.p_method === "maya" && co.body.p_coupon_code === "ALE2027" && co.body.p_ref_code === "ABC123" && co.body.p_terms_accepted === true, JSON.stringify(co.body));
const pm = calls.find((c) => c.url.includes("api.paymongo.com"))!;
const a = pm.body.data.attributes;
check("PayMongo: 4400 centavos, paymaya, order ref", a.line_items[0].amount === 4400 && a.payment_method_types[0] === "paymaya" && a.reference_number === "AP-20077", JSON.stringify(a));
check("PayMongo: return links on the caller's allowed origin", a.success_url === "https://arkiprep.test/enrolled?order=AP-20077" && a.cancel_url.startsWith("https://arkiprep.test/checkout?product=history-of-architecture-module-2-reviewer"), a.success_url + " " + a.cancel_url);
check("PayMongo: Basic auth with the secret key", pm.headers.get("authorization") === "Basic " + btoa("sk_test_Sim123:"));
const at = calls.find((c) => c.url.includes("/rpc/attach_checkout"))!;
check("attach_checkout stores the session id", at.body.p_provider_ref === "cs_sim1" && at.body.p_order_id === ORDER.order_id);
check("RPC order: payment_gate → create_order → attach_checkout", rpcCalls().join(",") === "payment_gate,create_order,attach_checkout", rpcCalls().join(","));
const gt = calls.find((c) => c.url.includes("/rpc/payment_gate"))!;
check("payment_gate gets the token uid and test_key=true for sk_test_", gt.body.p_uid === "11111111-2222-3333-4444-555555555555" && gt.body.p_test_key === true, JSON.stringify(gt.body));

// 1b. the gate refuses (students while closed or on a test key): nothing is created
for (const reason of ["PAYMENTS_TEST_ONLY", "PAYMENTS_CLOSED"]) {
  calls = []; routes = { ...base, "/rpc/payment_gate": () => j({ message: reason }, 400) };
  res = await createPayment(pay()); out = await res.json();
  check(`${reason} → 422 with reason, no order, PayMongo not called`, res.status === 422 && out.details?.reason === reason
    && rpcCalls().join(",") === "payment_gate" && !calls.some((c) => c.url.includes("paymongo")), res.status + JSON.stringify(out));
}

// 1c. a live key asks the gate with test_key=false
env.PAYMONGO_SECRET_KEY = "sk_live_Sim123";
calls = []; routes = { ...base, "api.paymongo.com/v1/checkout_sessions": () => j({ data: { id: "cs_sim2", attributes: { checkout_url: "https://checkout.paymongo.com/cs_sim2" } } }) };
res = await createPayment(pay());
check("live key → payment_gate test_key=false", res.status === 200 && calls.find((c) => c.url.includes("/rpc/payment_gate"))?.body.p_test_key === false);
env.PAYMONGO_SECRET_KEY = "sk_test_Sim123";

// 2. PayMongo refuses → order failed, 502, no attach
calls = []; routes = { ...base, "api.paymongo.com": () => j({ errors: [{ code: "parameter_invalid", detail: "bad" }] }, 400) };
res = await createPayment(pay()); out = await res.json();
check("PayMongo error → 502 upstream_failed", res.status === 502 && out.code === "upstream_failed", res.status + JSON.stringify(out));
check("PayMongo error → fail_order, no attach", rpcCalls().join(",") === "payment_gate,create_order,fail_order", rpcCalls().join(","));

// 3. SQL refusal passes its reason through, PayMongo never called
calls = []; routes = { ...base, "/rpc/create_order": () => j({ message: "ALREADY_OWNED" }, 400) };
res = await createPayment(pay()); out = await res.json();
check("ALREADY_OWNED → 409 with reason, PayMongo not called", res.status === 409 && out.details?.reason === "ALREADY_OWNED" && !calls.some((c) => c.url.includes("paymongo")), res.status + JSON.stringify(out));

// 4. bad input never reaches the database
calls = []; routes = { ...base };
res = await createPayment(pay("not-a-uuid"));
check("bad product id → 422, no RPC", res.status === 422 && rpcCalls().length === 0);
calls = [];
res = await createPayment(pay(undefined, { method: "bank" }));
check("method bank → 422 METHOD_INVALID, no RPC", res.status === 422 && rpcCalls().length === 0);
calls = []; routes = { ...base, "/auth/v1/user": () => j({ msg: "bad jwt" }, 401) };
const realSecret = env.SUPABASE_JWT_SECRET; env.SUPABASE_JWT_SECRET = "another-secret-another-secret-another-secret";
res = await createPayment(pay()); env.SUPABASE_JWT_SECRET = realSecret;
check("bad token → 401, no RPC", res.status === 401 && rpcCalls().length === 0, String(res.status));

// 5. missing secret key → config_missing, nothing created
env.PAYMONGO_SECRET_KEY = "";
calls = []; routes = { ...base };
res = await createPayment(pay());
check("no PayMongo key → 500 config_missing, no order created", res.status === 500 && rpcCalls().length === 0);
env.PAYMONGO_SECRET_KEY = "sk_test_Sim123";

// ---------------- webhook ----------------
const { handler: webhook } = await import(`${ROOT}/paymongo-webhook/index.ts`);
async function hmac(msg: string, secret = "whsk_sim") {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const event = (type = "checkout_session.payment.paid") => JSON.stringify({ data: { id: "evt_sim1", type: "event", attributes: { type, livemode: false, data: { id: "cs_sim1", type: "checkout_session", attributes: { reference_number: "AP-20077", metadata: { order_id: ORDER.order_id }, payments: [{ id: "pay_sim1", attributes: { amount: 4400, currency: "PHP", status: "paid" } }] } } } } });
const hook = async (raw: string, sig?: string) => new Request("https://proj.supabase.test/functions/v1/paymongo-webhook", {
  method: "POST", headers: { "content-type": "application/json", "paymongo-signature": sig ?? `t=1797400000,te=${await hmac("1797400000." + raw)},li=` }, body: raw,
});
const hookRoutes = (claim: boolean) => ({
  "/rpc/claim_payment_event": () => j({ claim, order_id: ORDER.order_id }),
  "/rpc/apply_payment_paid": () => j({ outcome: "fulfilled" }),
  "/rpc/finish_payment_event": () => j(null),
});

calls = []; routes = hookRoutes(true);
let raw = event();
res = await webhook(await hook(raw)); out = await res.json();
check("webhook: signed paid event → 200 fulfilled", res.status === 200 && out.outcome === "fulfilled", JSON.stringify(out));
check("webhook: claim → apply → finish", rpcCalls().join(",") === "claim_payment_event,apply_payment_paid,finish_payment_event", rpcCalls().join(","));
const cl = calls.find((c) => c.url.includes("claim_payment_event"))!.body;
check("webhook: claim passes event id, session id, metadata order", cl.p_event_id === "evt_sim1" && cl.p_session_id === "cs_sim1" && cl.p_order_id === ORDER.order_id);
const ap = calls.find((c) => c.url.includes("apply_payment_paid"))!.body;
check("webhook: apply gets ₱44.00 PHP and the pay_ id", ap.p_amount_php === 44 && ap.p_currency === "PHP" && ap.p_provider_payment_id === "pay_sim1" && ap.p_order_id === ORDER.order_id, JSON.stringify(ap).slice(0, 200));

calls = []; routes = hookRoutes(true);
res = await webhook(await hook(raw, `t=1797400000,te=${await hmac("1797400000." + raw, "whsk_wrong")},li=`));
check("webhook: wrong secret → 401, database untouched", res.status === 401 && calls.length === 0, String(res.status));
calls = [];
res = await webhook(await hook(raw.replace("4400", "100"), `t=1797400000,te=${await hmac("1797400000." + raw)},li=`));
check("webhook: tampered amount → 401", res.status === 401 && calls.length === 0);
calls = [];
res = await webhook(new Request("https://x/paymongo-webhook", { method: "POST", body: raw }));
check("webhook: no signature header → 401", res.status === 401 && calls.length === 0);

calls = []; routes = hookRoutes(false);
res = await webhook(await hook(raw)); out = await res.json();
check("webhook: finished duplicate → 200, not applied again", res.status === 200 && out.duplicate === true && rpcCalls().join(",") === "claim_payment_event", rpcCalls().join(","));

calls = []; routes = hookRoutes(true);
raw = event("payment.failed");
res = await webhook(await hook(raw)); out = await res.json();
check("webhook: other event types are stored and ignored", res.status === 200 && out.outcome === "ignored" && rpcCalls().join(",") === "claim_payment_event,finish_payment_event", rpcCalls().join(","));

calls = []; routes = { ...hookRoutes(true), "/rpc/apply_payment_paid": () => j({ message: "boom" }, 503) };
raw = event();
res = await webhook(await hook(raw));
check("webhook: database failure → 500 so PayMongo retries, not finished", res.status === 500 && !rpcCalls().includes("finish_payment_event"), res.status + " " + rpcCalls().join(","));

console.log(fails ? `${fails} FAILED` : "ALL SIMULATION CHECKS PASSED");
Deno.exit(fails ? 1 : 0);
