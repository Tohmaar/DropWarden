import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import worker from "./worker.js";

const store = new Map();
let limited = false;
const env = {
  STRIPE_SECRET_KEY: "sk_test",
  STRIPE_WEBHOOK_SECRET: "whsec_test",
  KEY_SECRET: "key_secret_test_0123456789_abcdefghijkl",
  SITE_URL: "https://site.test/",
  PRICE_MONTHLY: "price_m",
  PRICE_YEARLY: "price_y",
  PRICE_LIFETIME: "price_l",
  LICENSES: { get: async (key) => store.get(key) ?? null, put: async (key, value) => void store.set(key, value), delete: async (key) => void store.delete(key) },
  LIMITER: { limit: async () => ({ success: !limited }) },
};

const stripeCalls = [];
globalThis.fetch = async (url, init) => {
  stripeCalls.push({ url: String(url), body: String(init?.body ?? "") });
  if (String(url).endsWith("/checkout/sessions")) return Response.json({ url: "https://checkout.stripe.test/pay" });
  if (String(url).includes("/subscriptions/")) return Response.json({ items: { data: [{ current_period_end: Math.floor(Date.now() / 1000) + 86400 }] } });
  if (String(url).includes("/charges/ch_d1")) return Response.json({ id: "ch_d1", invoice: "in_7", payment_intent: "pi_7" });
  if (String(url).includes("/charges/ch_w")) return Response.json({ id: "ch_w", payment_intent: "pi_w" });
  if (String(url).includes("/charges/ch_r")) return Response.json({ id: "ch_r", payment_intent: "pi_r" });
  if (String(url).includes("/charges/ch_c")) return Response.json({ id: "ch_c", payment_intent: "pi_c" });
  if (String(url).includes("/charges/ch_d2")) return Response.json({ id: "ch_d2", payment_intent: "pi_8" });
  if (String(url).includes("/invoice_payments") && String(url).includes("pi_sub9")) return Response.json({ data: [{ invoice: "in_9" }] });
  if (String(url).includes("/invoice_payments")) return Response.json({ data: [] });
  if (String(url).endsWith("/billing_portal/sessions")) return Response.json({ url: "https://portal.stripe.test" });
  return Response.json({ error: { message: "unexpected" } }, { status: 500 });
};

const signed = (payload, secret = env.STRIPE_WEBHOOK_SECRET, timestamp = Math.floor(Date.now() / 1000)) => ({
  method: "POST",
  body: payload,
  headers: { "Stripe-Signature": `t=${timestamp},v1=${createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex")}` },
});

const call = (path, init) => worker.fetch(new Request(`https://api.test${path}`, init), env);
let eventCounter = 0;
const event = (type, object, id = `evt_${++eventCounter}`) => JSON.stringify({ id, type, data: { object } });
const DEVICE = "11111111-1111-4111-8111-111111111111";
const OTHER_DEVICE = "22222222-2222-4222-8222-222222222222";
const EXTENSION = "chrome-extension://abcdefghijklmnop";
const post = (path, body, headers = { Origin: EXTENSION }) => call(path, { method: "POST", headers, body: JSON.stringify(path === "/verify" ? { device: DEVICE, ...body } : body) });

let response = await call("/checkout?plan=yearly");
assert.equal(response.status, 303);
assert.equal(response.headers.get("location"), "https://checkout.stripe.test/pay");
assert.match(stripeCalls.at(-1).body, /mode=subscription/);
assert.match(stripeCalls.at(-1).body, /managed_payments%5Benabled%5D=true/);
assert.equal((await call("/checkout?plan=nope")).status, 400);

response = await call("/webhook", signed(event("checkout.session.completed", { id: "cs_1", mode: "payment", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_1" }), "wrong"));
assert.equal(response.status, 400);
response = await call("/webhook", signed(event("checkout.session.completed", { id: "cs_1", mode: "payment", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_1" }), env.STRIPE_WEBHOOK_SECRET, 1));
assert.equal(response.status, 400);

response = await call("/webhook", signed(event("checkout.session.completed", { id: "cs_1", mode: "payment", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_1" })));
assert.equal(response.status, 200);
const lifetimeKey = store.get("session:cs_1");
assert.match(lifetimeKey, /^DW-[0-9A-F]{8}(-[0-9A-F]{8}){3}$/);
assert.deepEqual(await (await post("/verify", { key: lifetimeKey })).json(), { valid: true, plan: "lifetime", expiresAt: null });
assert.equal((await post("/verify", { key: lifetimeKey })).headers.get("access-control-allow-origin"), EXTENSION);
assert.equal((await post("/verify", { key: lifetimeKey }, { Origin: "https://evil.test" })).headers.get("access-control-allow-origin"), null);
assert.equal((await post("/verify", { key: lifetimeKey })).headers.get("vary"), "Origin");
assert.deepEqual(await (await post("/verify", { key: "DW-00000000-00000000-00000000-00000000" })).json(), { valid: false });
assert.deepEqual(await (await post("/verify", { key: "<script>" })).json(), { valid: false });

const successPage = await (await call("/success?session_id=cs_1")).text();
assert.ok(successPage.includes(lifetimeKey));
assert.ok(!(await (await call("/success?session_id=cs_unknown")).text()).includes("DW-"));

await call("/webhook", signed(event("checkout.session.completed", { id: "cs_2", mode: "subscription", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_2", subscription: "sub_2" })));
const subscriptionKey = store.get("session:cs_2");
assert.equal((await (await post("/verify", { key: subscriptionKey })).json()).plan, "subscription");
assert.equal((await (await post("/verify", { key: subscriptionKey })).json()).valid, true);
assert.equal((await (await post("/portal", { key: subscriptionKey })).json()).url, "https://portal.stripe.test");

await call("/webhook", signed(event("customer.subscription.deleted", { id: "sub_2" })));
const record = JSON.parse(store.get(`key:${subscriptionKey}`));
store.set(`key:${subscriptionKey}`, JSON.stringify({ ...record, expiresAt: Date.now() - 4 * 86400000 }));
assert.equal((await (await post("/verify", { key: subscriptionKey })).json()).valid, false);

await call("/webhook", signed(event("invoice.paid", { subscription: "sub_2", lines: { data: [{ period: { end: Math.floor(Date.now() / 1000) + 86400 * 30 } }] } })));
assert.equal((await (await post("/verify", { key: subscriptionKey })).json()).valid, true);

assert.equal((await post("/portal", { key: "DW-00000000-00000000-00000000-00000000" })).status, 404);
assert.equal((await call("/nothing")).status, 404);
const dupEvent = event("checkout.session.completed", { id: "cs_3", mode: "payment", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_3", payment_intent: "pi_3" }, "evt_dup");
await call("/webhook", signed(dupEvent));
const dupKey = store.get("session:cs_3");
await call("/webhook", signed(dupEvent));
await call("/webhook", signed(event("checkout.session.completed", { id: "cs_3", mode: "payment", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_3", payment_intent: "pi_3" })));
assert.equal(store.get("session:cs_3"), dupKey);
assert.equal(store.get("pi:pi_3"), dupKey);
assert.equal((await (await post("/verify", { key: dupKey })).json()).valid, true);
await call("/webhook", signed(event("charge.refunded", { refunded: false, payment_intent: "pi_3" })));
assert.equal((await (await post("/verify", { key: dupKey })).json()).valid, true);
await call("/webhook", signed(event("charge.refunded", { refunded: true, payment_intent: "pi_3" })));
assert.deepEqual(await (await post("/verify", { key: dupKey })).json(), { valid: false });
assert.equal((await post("/portal", { key: dupKey })).status, 404);

await call("/webhook", signed(event("checkout.session.completed", { id: "cs_9", mode: "subscription", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_9", subscription: "sub_9" })));
const refundedSubscriptionKey = store.get("session:cs_9");
await call("/webhook", signed(event("invoice.paid", { id: "in_9", parent: { subscription_details: { subscription: "sub_9" } }, lines: { data: [{ period: { end: Math.floor(Date.now() / 1000) + 86400 * 30 } }] } })));
assert.equal((await (await post("/verify", { key: refundedSubscriptionKey })).json()).valid, true);
await call("/webhook", signed(event("charge.refunded", { refunded: true, payment_intent: "pi_sub9" })));
assert.deepEqual(await (await post("/verify", { key: refundedSubscriptionKey })).json(), { valid: false });

await call("/webhook", signed(event("invoice.paid", { parent: { subscription_details: { subscription: "sub_4" } }, lines: { data: [{ period: { end: Math.floor(Date.now() / 1000) + 86400 * 20 } }] } })));
assert.ok(store.has("pending:sub_4"));
await call("/webhook", signed(event("checkout.session.async_payment_succeeded", { id: "cs_4", mode: "subscription", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_4", subscription: "sub_4" })));
const pendingKey = store.get("session:cs_4");
assert.ok(JSON.parse(store.get(`key:${pendingKey}`)).expiresAt > Date.now() + 86400 * 19 * 1000);
await call("/webhook", signed(event("customer.subscription.deleted", { id: "sub_4", ended_at: Math.floor(Date.now() / 1000) - 86400 * 10 })));
assert.deepEqual(await (await post("/verify", { key: pendingKey })).json(), { valid: false });

assert.deepEqual(await (await post("/verify", { key: subscriptionKey })).json().then(({ valid }) => ({ valid })), { valid: true });
assert.equal((await call("/verify")).status, 405);
assert.equal((await call("/webhook", { method: "GET" })).status, 405);
assert.equal((await call("/verify", { method: "OPTIONS" })).status, 204);
assert.equal((await call("/checkout?plan=yearly", { method: "OPTIONS" })).status, 405);
const successHeaders = (await call("/success?session_id=cs_1")).headers;
assert.equal(successHeaders.get("referrer-policy"), "no-referrer");
assert.match(successHeaders.get("content-security-policy"), /default-src 'none'/);
assert.match(await (await call("/success?session_id=cs_unknown")).text(), /refresh/);
assert.ok(!(await (await call("/success?session_id=cs_unknown&try=20")).text()).includes("refresh"));
assert.equal((await call("/checkout?plan=yearly", {})).status, 303);
const savedPrice = env.PRICE_YEARLY;
env.PRICE_YEARLY = "";
assert.equal((await call("/checkout?plan=yearly")).status, 503);
env.PRICE_YEARLY = savedPrice;

await call("/webhook", signed(event("checkout.session.completed", { id: "cs_5", mode: "subscription", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_5", subscription: "sub_5" })));
const refundKey = store.get("session:cs_5");
await call("/webhook", signed(event("invoice.paid", { id: "in_5", subscription: "sub_5", payment_intent: "pi_5", lines: { data: [{ period: { end: Math.floor(Date.now() / 1000) + 86400 * 30 } }] } })));
assert.equal((await (await post("/verify", { key: refundKey })).json()).valid, true);
await call("/webhook", signed(event("charge.refunded", { refunded: true, invoice: "in_5", payment_intent: "pi_5" })));
assert.deepEqual(await (await post("/verify", { key: refundKey })).json(), { valid: false });
await call("/webhook", signed(event("invoice.paid", { id: "in_6", subscription: "sub_5", lines: { data: [{ period: { end: Math.floor(Date.now() / 1000) + 86400 * 60 } }] } })));
assert.equal((await (await post("/verify", { key: refundKey })).json()).valid, false);

await call("/webhook", signed(event("checkout.session.completed", { id: "cs_7", mode: "subscription", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_7", subscription: "sub_7" })));
const disputeKey = store.get("session:cs_7");
await call("/webhook", signed(event("invoice.paid", { id: "in_7", subscription: "sub_7", lines: { data: [{ period: { end: Math.floor(Date.now() / 1000) + 86400 * 30 } }] } })));
assert.equal((await (await post("/verify", { key: disputeKey })).json()).valid, true);
await call("/webhook", signed(event("charge.dispute.created", { charge: "ch_d1", payment_intent: "pi_7" })));
assert.deepEqual(await (await post("/verify", { key: disputeKey })).json(), { valid: false });

const bindKey = store.get("session:cs_1");
assert.equal((await (await post("/verify", { key: bindKey })).json()).valid, true);
assert.deepEqual(await (await post("/verify", { key: bindKey, device: OTHER_DEVICE })).json(), { valid: false, reason: "used" });
assert.deepEqual(await (await post("/verify", { key: bindKey, device: "bad" })).json(), { valid: false, reason: "device" });
await post("/release", { key: bindKey, device: OTHER_DEVICE });
assert.equal((await (await post("/verify", { key: bindKey, device: OTHER_DEVICE })).json()).reason, "used");
await post("/release", { key: bindKey, device: DEVICE });
assert.equal((await (await post("/verify", { key: bindKey, device: OTHER_DEVICE })).json()).valid, true);
await post("/release", { key: bindKey, device: OTHER_DEVICE });
assert.equal((await (await post("/verify", { key: bindKey })).json()).valid, true);

const savedSecret = env.KEY_SECRET;
env.KEY_SECRET = "short";
assert.equal((await post("/verify", { key: lifetimeKey })).status, 503);
env.KEY_SECRET = savedSecret;
assert.match((await call("/success?session_id=cs_1")).headers.get("content-security-policy"), /frame-ancestors 'none'/);

limited = true;
assert.equal((await post("/verify", { key: lifetimeKey })).status, 429);
assert.equal((await call("/checkout?plan=yearly")).status, 429);
limited = false;

await call("/webhook", signed(event("checkout.session.completed", { id: "cs_x", mode: "payment", payment_status: "paid", customer: "cus_x" })));
assert.equal(store.has("session:cs_x"), false);
await call("/webhook", signed(event("checkout.session.completed", { id: "cs_y", mode: "payment", payment_status: "no_payment_required", metadata: { app: "dropwarden" }, customer: "cus_y" })));
assert.equal(store.has("session:cs_y"), false);

await call("/webhook", signed(event("charge.refunded", { refunded: true, payment_intent: "pi_early" })));
await call("/webhook", signed(event("checkout.session.completed", { id: "cs_z", mode: "payment", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_z", payment_intent: "pi_early" })));
assert.deepEqual(await (await post("/verify", { key: store.get("session:cs_z") })).json(), { valid: false });

await call("/webhook", signed(event("checkout.session.completed", { id: "cs_w", mode: "payment", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_w", payment_intent: "pi_w" })));
const wonKey = store.get("session:cs_w");
await call("/webhook", signed(event("charge.dispute.created", { charge: "ch_w", payment_intent: "pi_w" })));
assert.equal((await (await post("/verify", { key: wonKey })).json()).valid, false);
await call("/webhook", signed(event("charge.dispute.closed", { status: "lost", charge: "ch_w", payment_intent: "pi_w" })));
assert.equal((await (await post("/verify", { key: wonKey })).json()).valid, false);
await call("/webhook", signed(event("charge.dispute.closed", { status: "won", charge: "ch_w", payment_intent: "pi_w" })));
assert.equal((await (await post("/verify", { key: wonKey })).json()).valid, true);

assert.equal((await call("/verify", { method: "POST", body: "null" })).status, 200);
assert.equal((await call("/verify", { method: "POST", body: JSON.stringify({ key: [lifetimeKey] }) })).status, 200);
assert.equal((await call("/portal", { method: "POST", body: "null" })).status, 404);
assert.equal((await call("/verify", { method: "POST", body: "x".repeat(5000) })).status, 200);
assert.deepEqual(await (await call("/success?session_id=cs_" + "a".repeat(300))).text().then((page) => page.includes("refresh")), false);

const failing = event("checkout.session.completed", { id: "cs_f", mode: "subscription", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_f", subscription: "sub_fail" }, "evt_fail");
const realFetch = globalThis.fetch;
globalThis.fetch = async () => Response.json({ error: { message: "down" } }, { status: 500 });
assert.equal((await call("/webhook", signed(failing))).status, 500);
assert.equal(store.has("evt:evt_fail"), false);
globalThis.fetch = realFetch;

env.LIVEMODE = "true";
await call("/webhook", signed(JSON.stringify({ id: "evt_test", livemode: false, type: "checkout.session.completed", data: { object: { id: "cs_t", mode: "payment", payment_status: "paid", metadata: { app: "dropwarden" } } } })));
assert.equal(store.has("session:cs_t"), false);
delete env.LIVEMODE;

await call("/webhook", signed(event("checkout.session.completed", { id: "cs_r", mode: "payment", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_r", payment_intent: "pi_r" })));
const refundedWonKey = store.get("session:cs_r");
await call("/webhook", signed(event("charge.refunded", { refunded: true, payment_intent: "pi_r" })));
await call("/webhook", signed(event("charge.dispute.created", { id: "dp_r", charge: "ch_r", payment_intent: "pi_r" })));
await call("/webhook", signed(event("charge.dispute.closed", { id: "dp_r", status: "won", charge: "ch_r", payment_intent: "pi_r" })));
assert.equal((await (await post("/verify", { key: refundedWonKey })).json()).valid, false);

await call("/webhook", signed(event("checkout.session.completed", { id: "cs_c", mode: "payment", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_c", payment_intent: "pi_c" })));
const closedKey = store.get("session:cs_c");
await call("/webhook", signed(event("charge.dispute.created", { id: "dp_c", charge: "ch_c", payment_intent: "pi_c" })));
assert.equal((await (await post("/verify", { key: closedKey })).json()).valid, false);
await call("/webhook", signed(event("charge.dispute.closed", { id: "dp_c", status: "warning_closed", charge: "ch_c", payment_intent: "pi_c" })));
assert.equal((await (await post("/verify", { key: closedKey })).json()).valid, true);

await call("/webhook", signed(event("charge.refunded", { refunded: true, payment_intent: "pi_early_sub" })));
await call("/webhook", signed(event("checkout.session.completed", { id: "cs_es", mode: "subscription", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_es", subscription: "sub_es" })));
await call("/webhook", signed(event("invoice.paid", { id: "in_es", subscription: "sub_es", payment_intent: "pi_early_sub", lines: { data: [{ period: { end: Math.floor(Date.now() / 1000) + 86400 * 30 } }] } })));
assert.equal((await (await post("/verify", { key: store.get("session:cs_es") })).json()).valid, false);

store.set("evt:evt_stale", String(Date.now() - 120000));
await call("/webhook", signed(event("checkout.session.completed", { id: "cs_st", mode: "payment", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_st" }, "evt_stale")));
assert.ok(store.has("session:cs_st"));
store.set("evt:evt_fresh", String(Date.now()));
await call("/webhook", signed(event("checkout.session.completed", { id: "cs_fr", mode: "payment", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_fr" }, "evt_fresh")));
assert.equal(store.has("session:cs_fr"), false);
assert.equal(store.get("evt:evt_stale"), "done");

assert.equal((await call("/webhook", signed(JSON.stringify({ id: "evt_empty", type: "invoice.paid" })))).status, 200);
assert.equal((await call("/verify", { method: "OPTIONS", headers: { Origin: "https://evil.test" } })).headers.get("access-control-allow-origin"), null);

limited = true;
const busy = await call("/success?session_id=cs_1");
assert.equal(busy.status, 429);
assert.match(await busy.text(), /refresh/);
limited = false;

await call("/webhook", signed(event("checkout.session.completed", { id: "cs_m", mode: "payment", payment_status: "paid", metadata: { app: "dropwarden" }, customer: "cus_m", payment_intent: "pi_c" })));
const twoDisputesKey = store.get("session:cs_m");
assert.equal(store.get("pi:pi_c"), twoDisputesKey);
await call("/webhook", signed(event("charge.dispute.created", { id: "dp_a", charge: "ch_c", payment_intent: "pi_c" })));
await call("/webhook", signed(event("charge.dispute.created", { id: "dp_b", charge: "ch_c", payment_intent: "pi_c" })));
await call("/webhook", signed(event("charge.dispute.closed", { id: "dp_b", status: "won", charge: "ch_c", payment_intent: "pi_c" })));
assert.equal((await (await post("/verify", { key: twoDisputesKey })).json()).valid, false);
await call("/webhook", signed(event("charge.dispute.closed", { id: "dp_a", status: "won", charge: "ch_c", payment_intent: "pi_c" })));
assert.equal((await (await post("/verify", { key: twoDisputesKey })).json()).valid, true);
console.log("worker ok");
