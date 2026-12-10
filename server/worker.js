const PLANS = {
  monthly: { mode: "subscription", price: "PRICE_MONTHLY" },
  yearly: { mode: "subscription", price: "PRICE_YEARLY" },
  lifetime: { mode: "payment", price: "PRICE_LIFETIME" },
};

const KEY_PATTERN = /^DW-[0-9A-F]{8}-[0-9A-F]{8}-[0-9A-F]{8}-[0-9A-F]{8}$/;
const SESSION_PATTERN = /^cs_[A-Za-z0-9_]{1,200}$/;
const EXTENSION_ORIGIN = /^(chrome|moz)-extension:\/\/[a-z0-9-]{1,64}$/i;
const APP_TAG = "dropwarden";
const MAX_BODY_BYTES = 1024;
const DONE = "done";
const CLAIM_STALE_MS = 60 * 1000;
const RESTORING_DISPUTE_STATUSES = ["won", "warning_closed"];
const REFUND_REASON = "refund";
const BIND_TTL_S = 60 * 60 * 24 * 90;
const GRACE_MS = 3 * 24 * 60 * 60 * 1000;
const SIGNATURE_TOLERANCE_S = 300;
const SESSION_TTL_S = 60 * 60 * 24 * 30;
const EVENT_TTL_S = 60 * 60 * 24 * 4;
const PENDING_TTL_S = 60 * 60 * 24 * 7;
const MAX_SUCCESS_ATTEMPTS = 20;
const MIN_KEY_SECRET_LENGTH = 32;
const DEVICE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STRIPE_API = "https://api.stripe.com/v1";

const CORS = {
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  Vary: "Origin",
};

const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const escapeHtml = (text) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

async function stripe(env, path, params, method = "POST") {
  const response = await fetch(`${STRIPE_API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: method === "GET" ? undefined : new URLSearchParams(params),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error?.message ?? `stripe ${response.status}`);
  return body;
}

const hexToBytes = (hex) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));

async function hmacKey(secret, usages) {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, usages);
}

async function deriveKey(env, sessionId) {
  const key = await hmacKey(env.KEY_SECRET, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`license:${sessionId}`));
  const hex = [...new Uint8Array(digest).slice(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `DW-${hex.slice(0, 8)}-${hex.slice(8, 16)}-${hex.slice(16, 24)}-${hex.slice(24, 32)}`;
}

async function signatureIsValid(body, header, secret) {
  const fields = (header ?? "").split(",").map((part) => part.split("="));
  const timestamp = fields.find(([name]) => name === "t")?.[1];
  const signatures = fields.filter(([name]) => name === "v1").map(([, value]) => value);
  if (!timestamp || !Number.isFinite(Number(timestamp)) || signatures.length === 0) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > SIGNATURE_TOLERANCE_S) return false;
  const key = await hmacKey(secret, ["verify"]);
  const payload = new TextEncoder().encode(`${timestamp}.${body}`);
  for (const signature of signatures) {
    if (/^[0-9a-f]{64}$/.test(signature) && (await crypto.subtle.verify("HMAC", key, hexToBytes(signature), payload))) return true;
  }
  return false;
}

const periodEnd = (subscription) => (subscription.current_period_end ?? subscription.items?.data?.[0]?.current_period_end ?? 0) * 1000;

const invoiceSubscription = (invoice) => invoice.subscription ?? invoice.parent?.subscription_details?.subscription ?? null;

const invoiceEnd = (invoice) => Math.max(0, ...(invoice.lines?.data ?? []).map((line) => line.period?.end ?? 0)) * 1000;

async function checkout(request, env) {
  const url = new URL(request.url);
  const plan = PLANS[url.searchParams.get("plan")];
  if (!plan) return json({ error: "unknown plan" }, 400);
  if (!env[plan.price] || !env.SITE_URL) return json({ error: "not configured" }, 503);
  const params = {
    mode: plan.mode,
    "line_items[0][price]": env[plan.price],
    "line_items[0][quantity]": "1",
    success_url: `${url.origin}/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: env.SITE_URL,
    "metadata[app]": APP_TAG,
  };
  if (env.MANAGED_PAYMENTS === "false") {
    params.allow_promotion_codes = "true";
    if (plan.mode === "payment") params.customer_creation = "always";
    if (env.AUTOMATIC_TAX === "true") params["automatic_tax[enabled]"] = "true";
  } else {
    params["managed_payments[enabled]"] = "true";
  }
  const session = await stripe(env, "/checkout/sessions", params);
  return Response.redirect(session.url, 303);
}

async function buildRecord(env, session) {
  if (session.mode !== "subscription") {
    return { plan: "lifetime", customer: session.customer, subscription: null, expiresAt: null };
  }
  const subscription = await stripe(env, `/subscriptions/${session.subscription}`, {}, "GET");
  const pending = Number(await env.LICENSES.get(`pending:${session.subscription}`)) || 0;
  return {
    plan: "subscription",
    customer: session.customer,
    subscription: session.subscription,
    expiresAt: Math.max(periodEnd(subscription), pending),
  };
}

async function completeCheckout(env, session) {
  if (session.metadata?.app !== APP_TAG || session.payment_status !== "paid") return;
  const key = await deriveKey(env, session.id);
  if (!(await env.LICENSES.get(`key:${key}`))) {
    await env.LICENSES.put(`key:${key}`, JSON.stringify(await buildRecord(env, session)));
  }
  if (session.mode === "subscription") await env.LICENSES.put(`sub:${session.subscription}`, key);
  if (session.mode === "payment" && session.payment_intent) {
    await env.LICENSES.put(`pi:${session.payment_intent}`, key);
    const early = await env.LICENSES.get(`revokedpi:${session.payment_intent}`);
    if (early) await setRevoked(env, `revoked:${key}`, parseReasons(early));
  }
  await env.LICENSES.put(`session:${session.id}`, key, { expirationTtl: SESSION_TTL_S });
}

async function updateSubscription(env, subscriptionId, end) {
  if (!subscriptionId || end === 0) return;
  const key = await env.LICENSES.get(`sub:${subscriptionId}`);
  if (!key) {
    const pending = Number(await env.LICENSES.get(`pending:${subscriptionId}`)) || 0;
    await env.LICENSES.put(`pending:${subscriptionId}`, String(Math.max(pending, end)), { expirationTtl: PENDING_TTL_S });
    return;
  }
  const record = JSON.parse(await env.LICENSES.get(`key:${key}`));
  await env.LICENSES.put(`key:${key}`, JSON.stringify({ ...record, expiresAt: Math.max(record.expiresAt ?? 0, end) }));
}

async function recordInvoice(env, invoice) {
  const subscriptionId = invoiceSubscription(invoice);
  await updateSubscription(env, subscriptionId, invoiceEnd(invoice));
  if (!subscriptionId) return;
  await env.LICENSES.put(`inv:${invoice.id}`, subscriptionId);
  if (!invoice.payment_intent) return;
  await env.LICENSES.put(`pisub:${invoice.payment_intent}`, subscriptionId);
  const early = await env.LICENSES.get(`revokedpi:${invoice.payment_intent}`);
  if (early) await setRevoked(env, `revokedsub:${subscriptionId}`, parseReasons(early));
}

async function cancelSubscription(env, subscription) {
  const endedAt = (subscription.ended_at ?? subscription.canceled_at ?? 0) * 1000 || Date.now();
  await env.LICENSES.put(`canceled:${subscription.id}`, String(endedAt));
}

async function invoiceOfPaymentIntent(env, paymentIntent) {
  if (!paymentIntent) return null;
  const query = `?payment[type]=payment_intent&payment[payment_intent]=${encodeURIComponent(paymentIntent)}&limit=1`;
  const payments = await stripe(env, `/invoice_payments${query}`, {}, "GET");
  return payments.data?.[0]?.invoice ?? null;
}

async function findLicense(env, charge) {
  const invoiceId = charge.invoice ?? (await invoiceOfPaymentIntent(env, charge.payment_intent));
  const subscriptionId =
    (invoiceId ? await env.LICENSES.get(`inv:${invoiceId}`) : null) ??
    (charge.payment_intent ? await env.LICENSES.get(`pisub:${charge.payment_intent}`) : null);
  const key =
    (subscriptionId ? await env.LICENSES.get(`sub:${subscriptionId}`) : null) ??
    (charge.payment_intent ? await env.LICENSES.get(`pi:${charge.payment_intent}`) : null);
  return { key, subscriptionId };
}

function parseReasons(stored) {
  if (!stored) return [];
  try {
    const reasons = JSON.parse(stored);
    if (Array.isArray(reasons)) return reasons;
  } catch {
    return [REFUND_REASON];
  }
  return [REFUND_REASON];
}

async function setRevoked(env, name, reasons) {
  const merged = new Set([...parseReasons(await env.LICENSES.get(name)), ...[reasons].flat()]);
  await env.LICENSES.put(name, JSON.stringify([...merged]));
}

async function clearRevoked(env, name, reason) {
  const remaining = parseReasons(await env.LICENSES.get(name)).filter((existing) => existing !== reason);
  if (remaining.length === 0) await env.LICENSES.delete(name);
  else await env.LICENSES.put(name, JSON.stringify(remaining));
}

async function revokeCharge(env, charge, reason = REFUND_REASON) {
  const { key, subscriptionId } = await findLicense(env, charge);
  if (key) await setRevoked(env, `revoked:${key}`, reason);
  else if (subscriptionId) await setRevoked(env, `revokedsub:${subscriptionId}`, reason);
  else if (charge.payment_intent) await setRevoked(env, `revokedpi:${charge.payment_intent}`, reason);
}

async function restoreCharge(env, charge, reason) {
  const { key, subscriptionId } = await findLicense(env, charge);
  if (key) await clearRevoked(env, `revoked:${key}`, reason);
  if (subscriptionId) await clearRevoked(env, `revokedsub:${subscriptionId}`, reason);
  if (charge.payment_intent) await clearRevoked(env, `revokedpi:${charge.payment_intent}`, reason);
}

const disputedCharge = async (env, dispute) => (dispute.charge ? stripe(env, `/charges/${dispute.charge}`, {}, "GET") : dispute);

const HANDLERS = {
  "checkout.session.completed": completeCheckout,
  "checkout.session.async_payment_succeeded": (env, object) => completeCheckout(env, object),
  "invoice.paid": recordInvoice,
  "customer.subscription.deleted": cancelSubscription,
  "charge.refunded": (env, object) => (object.refunded ? revokeCharge(env, object) : undefined),
  "charge.dispute.created": async (env, object) => revokeCharge(env, await disputedCharge(env, object), `dispute:${object.id}`),
  "charge.dispute.closed": async (env, object) =>
    RESTORING_DISPUTE_STATUSES.includes(object.status) ? restoreCharge(env, await disputedCharge(env, object), `dispute:${object.id}`) : undefined,
};

async function alreadyHandled(env, seen) {
  const state = await env.LICENSES.get(seen);
  if (state === DONE) return true;
  if (state && Date.now() - Number(state) < CLAIM_STALE_MS) return true;
  await env.LICENSES.put(seen, String(Date.now()), { expirationTtl: EVENT_TTL_S });
  return false;
}

async function webhook(request, env) {
  const body = await request.text();
  if (!(await signatureIsValid(body, request.headers.get("Stripe-Signature"), env.STRIPE_WEBHOOK_SECRET))) return json({ error: "bad signature" }, 400);
  const event = JSON.parse(body);
  if (!event.data?.object) return json({ received: true });
  if (env.LIVEMODE && event.livemode !== (env.LIVEMODE === "true")) return json({ received: true });
  const seen = `evt:${event.id}`;
  if (event.id && (await alreadyHandled(env, seen))) return json({ received: true });
  try {
    await HANDLERS[event.type]?.(env, event.data.object);
  } catch (error) {
    if (event.id) await env.LICENSES.delete(seen).catch(() => undefined);
    throw error;
  }
  if (event.id) await env.LICENSES.put(seen, DONE, { expirationTtl: EVENT_TTL_S });
  return json({ received: true });
}

async function success(request, env) {
  const params = new URL(request.url).searchParams;
  const sessionId = params.get("session_id") ?? "";
  const attempt = Math.max(0, Math.min(Number(params.get("try")) || 0, MAX_SUCCESS_ATTEMPTS));
  const key = SESSION_PATTERN.test(sessionId) ? await env.LICENSES.get(`session:${sessionId}`) : null;
  const retry = !key && attempt < MAX_SUCCESS_ATTEMPTS && SESSION_PATTERN.test(sessionId);
  const refresh = retry ? `<meta http-equiv="refresh" content="3;url=/success?session_id=${escapeHtml(sessionId)}&amp;try=${attempt + 1}">` : "";
  let content = "<p>This page is not valid. If you paid, contact support with your payment receipt.</p>";
  if (key) content = `<p>Your DropWarden Pro license key:</p><code>${escapeHtml(key)}</code><p>Open DropWarden, go to Settings, Pro, and paste it.</p>`;
  else if (retry) content = "<p>Confirming your payment…</p>";
  else if (SESSION_PATTERN.test(sessionId)) content = "<p>Your key is taking longer than expected. Contact support with your payment receipt.</p>";
  const page = `<!doctype html><meta charset="utf-8">${refresh}<title>DropWarden Pro</title><style>body{font:16px system-ui;background:#07110b;color:#e9f7ee;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center}code{display:block;font-size:20px;background:#0e1c13;border:1px solid #3be384;border-radius:10px;padding:14px;margin:12px;user-select:all}</style><main><h1>Thank you!</h1>${content}</main>`;
  return new Response(page, { headers: PAGE_HEADERS });
}

async function readRecord(env, key) {
  if (!KEY_PATTERN.test(key ?? "")) return null;
  const stored = await env.LICENSES.get(`key:${key}`);
  if (!stored) return null;
  const record = JSON.parse(stored);
  const subscription = record.subscription;
  const [revokedKey, revokedSub, canceled] = await Promise.all([
    env.LICENSES.get(`revoked:${key}`),
    subscription ? env.LICENSES.get(`revokedsub:${subscription}`) : null,
    subscription ? env.LICENSES.get(`canceled:${subscription}`) : null,
  ]);
  return { ...record, revoked: Boolean(revokedKey || revokedSub), canceledAt: canceled ? Number(canceled) : null };
}

function isActive(record) {
  if (record.revoked) return false;
  const end = record.canceledAt === null ? record.expiresAt : Math.min(record.canceledAt, record.expiresAt ?? record.canceledAt);
  return end === null || end + GRACE_MS > Date.now();
}

async function readBody(request) {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return {};
  const body = (() => {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  })();
  return body !== null && typeof body === "object" && !Array.isArray(body) ? body : {};
}

const asString = (value) => (typeof value === "string" ? value : "");

async function readDevice(request) {
  const body = await readBody(request);
  const device = asString(body.device);
  return { key: asString(body.key), device: DEVICE_PATTERN.test(device) ? device : null };
}

async function verify(request, env) {
  const { key, device } = await readDevice(request);
  const record = await readRecord(env, key);
  if (!record || !isActive(record)) return json({ valid: false });
  if (!device) return json({ valid: false, reason: "device" });
  const bound = await env.LICENSES.get(`bind:${key}`);
  if (bound && bound !== device) return json({ valid: false, reason: "used" });
  await env.LICENSES.put(`bind:${key}`, device, { expirationTtl: BIND_TTL_S });
  return json({ valid: true, plan: record.plan, expiresAt: record.expiresAt });
}

async function release(request, env) {
  const { key, device } = await readDevice(request);
  if (KEY_PATTERN.test(key ?? "") && device && (await env.LICENSES.get(`bind:${key}`)) === device) await env.LICENSES.delete(`bind:${key}`);
  return json({ released: true });
}

async function portal(request, env) {
  const record = await readRecord(env, asString((await readBody(request)).key));
  if (!record?.customer || record.revoked) return json({ error: "unknown license" }, 404);
  const session = await stripe(env, "/billing_portal/sessions", { customer: record.customer, return_url: env.SITE_URL });
  return json({ url: session.url });
}

const busyPage = (request) => {
  const url = new URL(request.url);
  const retry = escapeHtml(`${url.pathname}${url.search}`);
  const page = `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="10;url=${retry}"><title>DropWarden Pro</title><p>Too many requests. This page retries in a few seconds.</p>`;
  return new Response(page, { status: 429, headers: PAGE_HEADERS });
};

const ROUTES = {
  "/checkout": { method: "GET", handler: checkout, limited: true },
  "/success": { method: "GET", handler: success, limited: true, page: true },
  "/webhook": { method: "POST", handler: webhook },
  "/verify": { method: "POST", handler: verify, limited: true, cors: true },
  "/portal": { method: "POST", handler: portal, limited: true, cors: true },
  "/release": { method: "POST", handler: release, limited: true, cors: true },
};

const corsHeaders = (request) => {
  const origin = request.headers.get("Origin") ?? "";
  return EXTENSION_ORIGIN.test(origin) ? { ...CORS, "Access-Control-Allow-Origin": origin } : CORS;
};

const withCors = (response, request) => {
  const wrapped = new Response(response.body, response);
  for (const [name, value] of Object.entries(corsHeaders(request))) wrapped.headers.set(name, value);
  return wrapped;
};

const isConfigured = (env) =>
  Boolean(env.LICENSES && env.LIMITER && env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET && (env.KEY_SECRET ?? "").length >= MIN_KEY_SECRET_LENGTH);

async function allowed(request, env, path) {
  const address = request.headers.get("CF-Connecting-IP") ?? "unknown";
  return (await env.LIMITER.limit({ key: `${address}:${path}` })).success;
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const route = ROUTES[path];
    if (!route) return json({ error: "not found" }, 404);
    if (request.method === "OPTIONS" && route.cors) return new Response(null, { status: 204, headers: corsHeaders(request) });
    if (request.method !== route.method) return json({ error: "method not allowed" }, 405);
    if (!isConfigured(env)) return json({ error: "not configured" }, 503);
    try {
      if (route.limited && !(await allowed(request, env, path))) {
        const limited = route.page ? busyPage(request) : json({ error: "too many requests" }, 429);
        return route.cors ? withCors(limited, request) : limited;
      }
      const response = await route.handler(request, env);
      return route.cors ? withCors(response, request) : response;
    } catch (error) {
      console.error(error.message);
      const failure = json({ error: "server error" }, 500);
      return route.cors ? withCors(failure, request) : failure;
    }
  },
};
