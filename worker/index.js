// GLOWZ Jerky API — Cloudflare Worker + D1
//   POST  /api/orders                      customers submit an order
//   GET   /api/admin/orders?status=New     owner lists orders   (Bearer ADMIN_PASSWORD)
//   PATCH /api/admin/orders/:orderNumber   owner updates status / notes
// Everything else is served from the static site (see wrangler.toml [assets]).

const CANONICAL_HOST = "glowzjerky.com";

// ============ PRICING (keep in sync with app.js) ============
const SIZES = {
  regular: { label: "Regular", price: 25, credits: 1 },
  large:   { label: "Mega",    price: 70, credits: 3 },
};
const FLAVORS = {
  "Korean BBQ": false, "Kiawe Smoke": true, "Teriyaki": true, "Original": true,
  "Hickory Smoke": true, "Char Siu": false, "Old Fashion": true, "Mystery Bag": false,
}; // value = reduced sodium / sugar option allowed
const HEALTH = "Reduced Sodium + 50% Less Sugar";
const HEAT = /^(Black Pepper|(Ghost Pepper|Carolina Reaper) (10|[1-9])\/10)$/;
const PROMOS = [
  { min: 7, label: "Buy 7+ bags: $25 off", calc: () => 25 },
  { min: 3, label: "Buy 3+ bags: 5% off",  calc: sub => sub * 0.05 },
];
const MEMBERS_ENABLED = false; // member pricing is off until customer accounts exist (keep in sync with app.js)
const FREE_DELIVERY_MIN = 4;
const FREE_SHIPPING_MIN = 8;
const PAYMENTS = ["Cash", "Venmo", "Cash App", "Apple Pay"];
const STATUSES = ["New", "Preparing", "Ready", "Completed", "Canceled"];

// ============ HELPERS ============
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
const bad = msg => json({ error: msg }, 400);
const round2 = n => Math.round(n * 100) / 100;
const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

function validMods(flavor, mods) {
  if (!mods) return true;
  const parts = mods.split(" · ");
  if (parts.length > 2) return false;
  let heat = 0, health = 0;
  for (const p of parts) {
    if (p === HEALTH && FLAVORS[flavor]) health++;
    else if (HEAT.test(p)) heat++;
    else return false;
  }
  return heat <= 1 && health <= 1;
}

function hawaiiDate() {
  const d = new Date(Date.now() - 10 * 3600 * 1000); // HST, no DST
  return d.toISOString().slice(2, 10).replace(/-/g, "");
}

function orderNumber() {
  const n = crypto.getRandomValues(new Uint16Array(1))[0] % 9000 + 1000;
  return `GLZ-${hawaiiDate()}-${n}`;
}

async function isOwner(request, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const given = (request.headers.get("authorization") || "").replace(/^Bearer /, "");
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(given)),
    crypto.subtle.digest("SHA-256", enc.encode(env.ADMIN_PASSWORD)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

// ============ ROUTES ============
async function createOrder(request, env) {
  const raw = await request.text();
  if (raw.length > 20000) return bad("Order too large");
  let body;
  try { body = JSON.parse(raw); } catch { return bad("Invalid JSON"); }

  if (body.website) return json({ ok: true }); // honeypot: bots fill hidden fields

  const name = str(body.name, 100);
  const email = str(body.email, 150).toLowerCase();
  const phone = str(body.phone, 25);
  const address = str(body.address, 300);
  const fulfillment = body.fulfillment;
  const payment = body.payment;
  const member = MEMBERS_ENABLED && body.member === true;

  if (!name) return bad("Name is required");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad("Please enter a valid email");
  const digits = phone.replace(/\D/g, "");
  if (!/^[0-9+().\s-]+$/.test(phone) || digits.length < 7 || digits.length > 15) return bad("Please enter a valid phone number");
  if (!["pickup", "delivery", "shipping"].includes(fulfillment)) return bad("Invalid fulfillment");
  if (fulfillment !== "pickup" && !address) return bad("Address is required for delivery or shipping");
  if (!PAYMENTS.includes(payment)) return bad("Invalid payment method");
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 40) return bad("Cart is empty");

  // Re-price every line on the server; never trust client totals
  const items = [];
  for (const i of body.items) {
    const size = SIZES[i?.size];
    const qty = Number(i?.qty);
    const mods = str(i?.mods, 120);
    if (!(i?.flavor in FLAVORS) || !size || !Number.isInteger(qty) || qty < 1 || qty > 50) return bad("Invalid item");
    if (!validMods(i.flavor, mods)) return bad(`Invalid options for ${i.flavor}`);
    items.push({ flavor: i.flavor, size: i.size, sizeLabel: size.label, mods, qty, ready: i.ready === true, price: size.price * qty });
  }

  const subtotal = items.reduce((s, i) => s + i.price, 0);
  const credits = items.reduce((s, i) => s + SIZES[i.size].credits * i.qty, 0);
  const bags = items.reduce((s, i) => s + i.qty, 0);
  const best = PROMOS.filter(p => credits >= p.min)
    .map(p => ({ label: p.label, amount: p.calc(subtotal) }))
    .sort((a, b) => b.amount - a.amount)[0];
  const discount = member && best ? round2(best.amount) : 0;
  const promo = discount ? best.label : null;

  const tip = round2(Number(body.tip) || 0);
  if (tip < 0 || (tip > 0 && tip < 1) || tip > 10000) return bad("Tips must be $1 or more");

  const shippingNote =
    fulfillment === "pickup" ? "Free" :
    fulfillment === "delivery" ? (credits >= FREE_DELIVERY_MIN ? "Free" : "TBD") :
    (credits >= FREE_SHIPPING_MIN ? "Free" : "Quoted");
  const total = round2(subtotal - discount + tip);

  for (let attempt = 0; attempt < 5; attempt++) {
    const number = orderNumber();
    try {
      await env.DB.prepare(
        `INSERT INTO orders (order_number, customer_name, contact, email, phone, address, fulfillment, payment, member,
           items, bags, bag_credits, subtotal, discount, promo, tip, total, shipping_note)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)`
      ).bind(number, name, `${phone} · ${email}`, email, phone, address || null, fulfillment, payment, member ? 1 : 0,
        JSON.stringify(items), bags, credits, subtotal, discount, promo, tip, total, shippingNote).run();
      return json({ ok: true, orderNumber: number, subtotal, discount, promo, tip, total, shippingNote }, 201);
    } catch (err) {
      if (!String(err).includes("UNIQUE")) throw err; // retry only on order-number collision
    }
  }
  return json({ error: "Could not create order, please try again" }, 503);
}

async function listOrders(url, env) {
  const status = url.searchParams.get("status");
  const limit = Math.min(Number(url.searchParams.get("limit")) || 200, 500);
  const stmt = STATUSES.includes(status)
    ? env.DB.prepare("SELECT * FROM orders WHERE status = ?1 ORDER BY created_at DESC LIMIT ?2").bind(status, limit)
    : env.DB.prepare("SELECT * FROM orders ORDER BY created_at DESC LIMIT ?1").bind(limit);
  const { results } = await stmt.all();
  return json({ orders: results.map(o => ({
    ...o, items: JSON.parse(o.items), member: !!o.member,
    stock_deducted: o.stock_deducted ? JSON.parse(o.stock_deducted) : null,
  })) });
}

// ============ STOCK ============
const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ', 'now')";
const stockLabel = r => `${r.flavor} · ${SIZES[r.size]?.label || r.size}${r.mods ? " · " + r.mods : ""}`;

// Records a stock change; runs after the UPDATE in the same batch so qty_after is the new count
const logStock = (env, id, label, change, reason, orderNumber = null) =>
  env.DB.prepare(
    `INSERT INTO inventory_log (inventory_id, label, change, qty_after, reason, order_number)
     SELECT id, ?2, ?3, qty, ?4, ?5 FROM inventory WHERE id = ?1`
  ).bind(id, label, change, reason, orderNumber);

async function listInventory(env) {
  const [items, log] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM inventory ORDER BY flavor, size, mods"),
    env.DB.prepare("SELECT * FROM inventory_log ORDER BY created_at DESC, id DESC LIMIT 100"),
  ]);
  return json({ items: items.results.map(r => ({ ...r, label: stockLabel(r) })), log: log.results });
}

// Public "Available now" list: only products with bags on hand, nothing internal
async function listPublicInventory(env) {
  const { results } = await env.DB.prepare(
    "SELECT flavor, size, mods, qty FROM inventory WHERE qty > 0 ORDER BY flavor, size, mods"
  ).all();
  return new Response(JSON.stringify({ items: results.filter(r => r.flavor in FLAVORS && SIZES[r.size]) }), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=30" },
  });
}

// Set the count for a product (creates it if new)
async function setInventory(request, env) {
  let body;
  try { body = await request.json(); } catch { return bad("Invalid JSON"); }
  const flavor = body.flavor, size = body.size, mods = str(body.mods, 120), qty = Number(body.qty);
  if (!(flavor in FLAVORS) || !SIZES[size]) return bad("Pick a flavor and size");
  if (!validMods(flavor, mods)) return bad(`Those options aren't available for ${flavor}`);
  if (!Number.isInteger(qty) || qty < 0 || qty > 10000) return bad("Count must be a whole number from 0 to 10,000");

  const label = stockLabel({ flavor, size, mods });
  const existing = await env.DB.prepare("SELECT id, qty FROM inventory WHERE flavor = ?1 AND size = ?2 AND mods = ?3")
    .bind(flavor, size, mods).first();
  if (existing) {
    if (existing.qty === qty) return json({ ok: true });
    await env.DB.batch([
      env.DB.prepare(`UPDATE inventory SET qty = ?1, updated_at = ${NOW} WHERE id = ?2`).bind(qty, existing.id),
      logStock(env, existing.id, label, qty - existing.qty, "Count updated"),
    ]);
  } else {
    const row = await env.DB.prepare("INSERT INTO inventory (flavor, size, mods, qty) VALUES (?1, ?2, ?3, ?4) RETURNING id")
      .bind(flavor, size, mods, qty).first();
    await logStock(env, row.id, label, qty, "Added to stock list").run();
  }
  return json({ ok: true });
}

async function adjustInventory(id, request, env) {
  let body;
  try { body = await request.json(); } catch { return bad("Invalid JSON"); }
  const delta = Number(body.delta);
  if (!Number.isInteger(delta) || !delta || Math.abs(delta) > 1000) return bad("Invalid adjustment");
  const row = await env.DB.prepare("SELECT * FROM inventory WHERE id = ?1").bind(id).first();
  if (!row) return json({ error: "Not found" }, 404);
  const change = Math.max(row.qty + delta, 0) - row.qty;
  if (!change) return json({ ok: true });
  await env.DB.batch([
    env.DB.prepare(`UPDATE inventory SET qty = qty + ?1, updated_at = ${NOW} WHERE id = ?2`).bind(change, id),
    logStock(env, id, stockLabel(row), change, change > 0 ? "Added by owner" : "Removed by owner"),
  ]);
  return json({ ok: true });
}

async function deleteInventory(id, env) {
  const row = await env.DB.prepare("SELECT * FROM inventory WHERE id = ?1").bind(id).first();
  if (!row) return json({ error: "Not found" }, 404);
  await env.DB.batch([
    logStock(env, id, stockLabel(row), -row.qty, "Removed from stock list"),
    env.DB.prepare("DELETE FROM inventory WHERE id = ?1").bind(id),
  ]);
  return json({ ok: true });
}

// Which stock rows to take from for an order: matching flavor + size + options, never below 0
function planDeduction(items, stock) {
  const taken = new Map();
  for (const i of items) {
    const row = stock.find(r => r.flavor === i.flavor && r.size === i.size && r.mods === (i.mods || ""));
    if (!row) continue;
    const take = Math.min(i.qty, row.qty - (taken.get(row.id) || 0));
    if (take > 0) taken.set(row.id, (taken.get(row.id) || 0) + take);
  }
  return [...taken].map(([id, qty]) => ({ id, qty, label: stockLabel(stock.find(r => r.id === id)) }));
}

async function updateOrder(number, request, env) {
  let body;
  try { body = await request.json(); } catch { return bad("Invalid JSON"); }
  const order = await env.DB.prepare("SELECT status, items, stock_deducted FROM orders WHERE order_number = ?1")
    .bind(number).first();
  if (!order) return json({ error: "Order not found" }, 404);

  const sets = [], args = [], stockStmts = [], stock = [];
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status)) return bad("Invalid status");
    sets.push(`status = ?${args.push(body.status)}`);

    if (body.status === "Completed" && order.status !== "Completed" && !order.stock_deducted) {
      // Completed: take the items out of stock (once)
      const { results } = await env.DB.prepare("SELECT * FROM inventory").all();
      const plan = planDeduction(JSON.parse(order.items), results);
      for (const p of plan) {
        stockStmts.push(
          env.DB.prepare(`UPDATE inventory SET qty = MAX(qty - ?1, 0), updated_at = ${NOW} WHERE id = ?2`).bind(p.qty, p.id),
          logStock(env, p.id, p.label, -p.qty, "Order completed", number));
        stock.push({ label: p.label, change: -p.qty });
      }
      sets.push(`stock_deducted = ?${args.push(JSON.stringify(plan.map(({ id, qty, label }) => ({ id, qty, label }))))}`);
    } else if (order.status === "Completed" && body.status !== "Completed" && order.stock_deducted) {
      // Moved back out of Completed: put those items back
      for (const p of JSON.parse(order.stock_deducted)) {
        stockStmts.push(
          env.DB.prepare(`UPDATE inventory SET qty = qty + ?1, updated_at = ${NOW} WHERE id = ?2`).bind(p.qty, p.id),
          logStock(env, p.id, p.label, p.qty, `Order moved back to ${body.status}`, number));
        stock.push({ label: p.label, change: p.qty });
      }
      sets.push("stock_deducted = NULL");
    }
  }
  if (body.owner_notes !== undefined) sets.push(`owner_notes = ?${args.push(str(body.owner_notes, 2000) || null)}`);
  if (!sets.length) return bad("Nothing to update");
  sets.push(`updated_at = ${NOW}`);

  // One batch = all-or-nothing, so stock and the order can't get out of step
  await env.DB.batch([
    env.DB.prepare(`UPDATE orders SET ${sets.join(", ")} WHERE order_number = ?${args.push(number)}`).bind(...args),
    ...stockStmts,
  ]);
  return json({ ok: true, stock });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method;

    // One real address: send www, workers.dev and plain-http visitors to https://glowzjerky.com (keeps path and query)
    if (env.CANONICAL_REDIRECT !== "off" &&
        (url.hostname === `www.${CANONICAL_HOST}` || url.hostname.endsWith(".workers.dev") ||
         (url.hostname === CANONICAL_HOST && url.protocol === "http:"))) {
      const to = `https://${CANONICAL_HOST}${pathname}${url.search}`;
      return Response.redirect(to, method === "GET" || method === "HEAD" ? 301 : 308);
    }

    try {
      if (pathname === "/api/orders" && method === "POST") return await createOrder(request, env);
      if (pathname === "/api/inventory" && method === "GET") return await listPublicInventory(env);

      if (pathname.startsWith("/api/admin/")) {
        if (!(await isOwner(request, env))) return json({ error: "Unauthorized" }, 401);
        if (pathname === "/api/admin/orders" && method === "GET") return await listOrders(url, env);
        const m = pathname.match(/^\/api\/admin\/orders\/(GLZ-\d{6}-\d{4})$/);
        if (m && method === "PATCH") return await updateOrder(m[1], request, env);
        if (pathname === "/api/admin/inventory" && method === "GET") return await listInventory(env);
        if (pathname === "/api/admin/inventory" && method === "PUT") return await setInventory(request, env);
        const inv = pathname.match(/^\/api\/admin\/inventory\/(\d+)$/);
        if (inv && method === "PATCH") return await adjustInventory(Number(inv[1]), request, env);
        if (inv && method === "DELETE") return await deleteInventory(Number(inv[1]), env);
      }

      if (pathname.startsWith("/api/")) return json({ error: "Not found" }, 404);
      return env.ASSETS.fetch(request);
    } catch (err) {
      console.error(err);
      return json({ error: "Server error" }, 500);
    }
  },
};
