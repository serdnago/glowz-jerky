// GLOWZ owner orders dashboard — talks to /api/admin/* with the admin password
const STATUSES = ["New", "Preparing", "Ready", "Completed", "Canceled"];
const SHIP = { pickup: "🤙 Pickup", delivery: "🏝️ Oʻahu delivery", shipping: "📦 USA shipping" };

const $ = s => document.querySelector(s);
const money = n => "$" + Number(n).toFixed(2).replace(/\.00$/, "");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const when = iso => new Date(iso).toLocaleString("en-US", { timeZone: "Pacific/Honolulu", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

let password = "";
try { password = sessionStorage.getItem("glowzAdmin") || ""; } catch {}
// Flavors and whether they offer reduced sodium / sugar (keep in sync with app.js)
const FLAVORS = {
  "Korean BBQ": false, "Kiawe Smoke": true, "Teriyaki": true, "Original": true,
  "Hickory Smoke": true, "Char Siu": false, "Old Fashion": true, "Mystery Bag": false,
};
const HEALTH = "Reduced Sodium + 50% Less Sugar";
const SCALED_HEAT = ["Ghost Pepper", "Carolina Reaper"];

let orders = [];
let stock = { items: [], log: [] };
let promos = [];
let credits = { customers: [], log: [] };
let filter = "Open";
let view = "orders";
let justChanged = null; // order whose status was just changed: stays visible with notify buttons lit

function toast(msg) {
  const t = $("#adminToast");
  t.textContent = msg;
  t.classList.add("is-on");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("is-on"), 4000);
}

const stockFor = i => stock.items.find(r => r.flavor === i.flavor && r.size === i.size && r.mods === (i.mods || ""));

// ============ CUSTOMER NOTIFICATIONS (sent from the owner's own phone) ============
function statusMessage(o) {
  const first = String(o.customer_name).trim().split(/\s+/)[0];
  const n = o.order_number;
  const pay = `Total ${money(o.total)}, pay with ${o.payment}.`;
  const ready = {
    pickup: `is READY for pickup! 🤙 Reply to set a pickup time. ${pay}`,
    delivery: `is READY! We'll reach out to schedule your Oʻahu delivery. ${pay}`,
    shipping: `is packed and shipping soon! 📦 ${pay}`,
  }[o.fulfillment];
  return {
    New: `Aloha ${first}! We got your GLOWZ Jerky order ${n} 🤙 We'll confirm with you soon.`,
    Preparing: `Aloha ${first}! Your GLOWZ Jerky order ${n} is being made now 🔥 Made-to-order jerky takes about 1–2 weeks. Mahalo!`,
    Ready: `Aloha ${first}! Your GLOWZ Jerky order ${n} ${ready}`,
    Completed: `Mahalo ${first} for your GLOWZ Jerky order ${n}! Hope you love it 🤙${o.credit_earned > 0 ? ` You earned ${money(o.credit_earned)} in GLOWZ credit — it comes off your next order automatically when you use this email and phone.` : ""} We'd love a review: ${location.origin}/#reviews`,
    Canceled: `Aloha ${first}, your GLOWZ Jerky order ${n} has been canceled. Questions? Just reply to this message.`,
  }[o.status];
}

function notifyLinks(o) {
  const msg = statusMessage(o);
  if (!msg) return "";
  let digits = String(o.phone || "").replace(/[^\d+]/g, "");
  if (/^\d{10}$/.test(digits)) digits = "+1" + digits; // US number without country code
  const text = digits ? `<a class="btn btn--sm btn--lava" href="sms:${esc(digits)}?&body=${encodeURIComponent(msg)}">📱 Text customer</a>` : "";
  const mail = o.email
    ? `<a class="btn btn--sm btn--dark" href="mailto:${esc(o.email)}?subject=${encodeURIComponent(`Your GLOWZ Jerky order ${o.order_number}: ${o.status}`)}&body=${encodeURIComponent(msg)}">📩 Email customer</a>`
    : "";
  if (!text && !mail) return "";
  return `<div class="notify ${o.order_number === justChanged ? "is-lit" : ""}">
    <span class="notify__label">${o.order_number === justChanged ? `✅ Marked <b>${esc(o.status)}</b> — let ${esc(String(o.customer_name).split(/\s+/)[0])} know:` : `Tell the customer it's <b>${esc(o.status)}</b>:`}</span>
    ${text}${mail}
  </div>`;
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { "content-type": "application/json", authorization: "Bearer " + password, ...(opts.headers || {}) },
  });
  if (res.status === 401) { signOut("Wrong password."); throw new Error("unauthorized"); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function signOut(msg) {
  password = "";
  try { sessionStorage.removeItem("glowzAdmin"); } catch {}
  $("#admin").hidden = true;
  $("#login").hidden = false;
  $("#loginErr").hidden = !msg;
  $("#loginErr").textContent = msg || "";
}

async function load() {
  $("#updated").textContent = "Loading…";
  try {
    let p;
    [{ orders }, stock, p, credits] = await Promise.all([
      api("/api/admin/orders?limit=500"), api("/api/admin/inventory"), api("/api/admin/promos"), api("/api/admin/credits")]);
    promos = p.tiers;
    $("#login").hidden = true;
    $("#admin").hidden = false;
    $("#updated").textContent = "Updated " + new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    render();
    renderStock();
    renderPromos();
    renderCredits();
  } catch (err) {
    if (err.message !== "unauthorized") $("#updated").textContent = "⚠️ " + err.message;
  }
}

// On open orders, show how many of each item are already in stock
function stockBadge(o, i) {
  if (o.status === "Completed" || o.status === "Canceled") return "";
  const row = stockFor(i);
  if (!row) return "";
  return row.qty > 0
    ? `<span class="in-stock">📦 ${row.qty} in stock</span>`
    : `<span class="in-stock none">0 in stock</span>`;
}

function render() {
  const open = orders.filter(o => ["New", "Preparing", "Ready"].includes(o.status));
  const done = orders.filter(o => o.status === "Completed");
  $("#stats").innerHTML = `
    <div class="stat"><b>${orders.filter(o => o.status === "New").length}</b><small>New orders</small></div>
    <div class="stat"><b>${open.length}</b><small>Open (new / preparing / ready)</small></div>
    <div class="stat"><b>${open.reduce((s, o) => s + o.bags, 0)}</b><small>Bags to make</small></div>
    <div class="stat"><b>${money(done.reduce((s, o) => s + o.total, 0))}</b><small>Completed sales</small></div>`;

  const tabs = ["Open", ...STATUSES, "All"];
  const count = t => t === "All" ? orders.length : t === "Open" ? open.length : orders.filter(o => o.status === t).length;
  $("#filters").innerHTML = tabs.map(t =>
    `<button data-filter="${t}" class="${t === filter ? "is-active" : ""}">${t} (${count(t)})</button>`).join("");

  const shown = (filter === "All" ? orders : filter === "Open" ? open : orders.filter(o => o.status === filter).slice())
    .concat(orders.filter(o => o.order_number === justChanged)) // keep it on screen until its customer is notified
    .filter((o, i, all) => all.indexOf(o) === i);
  $("#orders").innerHTML = shown.length ? shown.map(o => `
    <article class="order" data-status="${esc(o.status)}" data-num="${esc(o.order_number)}">
      <div class="order__head">
        <span class="order__num">${esc(o.order_number)}</span>
        <span class="order__meta">${when(o.created_at)} HST</span>
        <span class="order__total">${money(o.total)}</span>
      </div>
      <ul>${o.items.map(i => `<li><b>${i.qty} ×</b> ${esc(i.flavor)} — ${esc(i.sizeLabel)}${i.mods ? " · " + esc(i.mods) : ""}${i.ready ? " · ✅ ready stock" : ""}${stockBadge(o, i)}</li>`).join("")}</ul>
      ${o.stock_deducted?.length ? `<div class="order__meta">📦 Taken from stock: ${o.stock_deducted.map(p => `${p.qty} × ${esc(p.label)}`).join(", ")}</div>` : ""}
      <div class="order__grid">
        <div><span>Customer:</span> ${esc(o.customer_name)}${o.member ? " ⭐ member" : ""}</div>
        ${o.email || o.phone ? `
        <div><span>Email:</span> ${o.email ? `<a href="mailto:${esc(o.email)}">${esc(o.email)}</a>` : "—"}</div>
        <div><span>Phone:</span> ${o.phone ? `<a href="tel:${esc(o.phone.replace(/[^\d+]/g, ""))}">${esc(o.phone)}</a> · <a href="sms:${esc(o.phone.replace(/[^\d+]/g, ""))}">text</a>` : "—"}</div>` : `
        <div><span>Contact:</span> ${esc(o.contact)}</div>`}
        <div><span>Fulfillment:</span> ${SHIP[o.fulfillment] || esc(o.fulfillment)}${o.shipping_note && o.shipping_note !== "Free" ? ` (${esc(o.shipping_note)})` : ""}</div>
        <div><span>Pays with:</span> ${esc(o.payment)}</div>
        ${o.address ? `<div style="grid-column:1/-1"><span>Address:</span> ${esc(o.address)}</div>` : ""}
        <div><span>Bags:</span> ${o.bags} (${o.bag_credits} credits)</div>
        <div><span>Subtotal:</span> ${money(o.subtotal)}${o.discount ? ` − ${money(o.discount)} (${esc(o.promo)})` : ""}${o.credit_used ? ` − ${money(o.credit_used)} store credit` : ""}${o.tip ? ` + ${money(o.tip)} tip` : ""}</div>
        ${o.credit_earned > 0 ? `<div style="grid-column:1/-1"><span>Credit:</span> 🎁 ${o.status === "Completed" ? `<b>${money(o.credit_earned)} added</b> to their balance` : o.status === "Canceled" ? `${money(o.credit_earned)} not earned (canceled)` : `earns <b>${money(o.credit_earned)}</b> when Completed`}${o.credit_detail?.length ? ` (${o.credit_detail.map(g => `${g.bags} bags: ${esc(g.label)}`).join(" + ")})` : ""}</div>` : ""}
      </div>
      <div class="order__actions">
        <select data-status aria-label="Order status">${STATUSES.map(s => `<option ${s === o.status ? "selected" : ""}>${s}</option>`).join("")}</select>
        <textarea data-notes placeholder="Private notes (paid? pickup time?)">${esc(o.owner_notes)}</textarea>
        <button class="btn btn--sm btn--dark" data-save-notes>Save notes</button>
      </div>
      ${notifyLinks(o)}
    </article>`).join("") : `<div class="empty">No ${filter === "All" ? "" : filter.toLowerCase() + " "}orders yet. 🤙</div>`;
}

$("#login").addEventListener("submit", e => {
  e.preventDefault();
  password = $("#pw").value;
  try { sessionStorage.setItem("glowzAdmin", password); } catch {}
  load();
});
$("#logout").addEventListener("click", () => signOut());
$("#refresh").addEventListener("click", load);
$("#filters").addEventListener("click", e => {
  const b = e.target.closest("[data-filter]");
  if (b) { filter = b.dataset.filter; justChanged = null; render(); }
});

$("#orders").addEventListener("change", async e => {
  if (!e.target.matches("[data-status]")) return;
  const card = e.target.closest(".order");
  const num = card.dataset.num;
  const status = e.target.value;
  try {
    const res = await api(`/api/admin/orders/${num}`, { method: "PATCH", body: JSON.stringify({ status }) });
    justChanged = num;
    if (res.creditNote) setTimeout(() => toast("🎁 " + res.creditNote), res.stock?.length ? 4200 : 0);
    if (res.creditNote && !res.stock?.length) {
      await load(); // refresh the order and customer balances
    } else if (res.stock?.length) {
      const taken = res.stock[0].change < 0;
      toast(`📦 ${taken ? "Taken from" : "Put back into"} stock: ` +
        res.stock.map(s => `${Math.abs(s.change)} × ${s.label}`).join(", "));
      await load(); // refresh counts and the order's stock record
    } else {
      orders.find(o => o.order_number === num).status = status;
      if (status === "Completed") toast("Completed — none of these items were in stock, so stock is unchanged.");
      render();
    }
    document.querySelector(`.order[data-num="${num}"] .notify`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  } catch (err) {
    if (err.message !== "unauthorized") { alert(err.message); load(); }
  }
});

$("#orders").addEventListener("click", async e => {
  if (!e.target.matches("[data-save-notes]")) return;
  const card = e.target.closest(".order");
  const num = card.dataset.num;
  const owner_notes = card.querySelector("[data-notes]").value;
  try {
    await api(`/api/admin/orders/${num}`, { method: "PATCH", body: JSON.stringify({ owner_notes }) });
    orders.find(o => o.order_number === num).owner_notes = owner_notes;
    e.target.textContent = "Saved ✓";
    setTimeout(() => (e.target.textContent = "Save notes"), 1500);
  } catch (err) {
    if (err.message !== "unauthorized") alert(err.message);
  }
});

// ============ STOCK ============
function renderStock() {
  const items = stock.items;
  const total = items.reduce((s, r) => s + r.qty, 0);
  const regular = items.filter(r => r.size === "regular").reduce((s, r) => s + r.qty, 0);
  $("#stockStats").innerHTML = `
    <div class="stat"><b>${total}</b><small>Bags in stock</small></div>
    <div class="stat"><b>${regular}</b><small>Regular · 4.5 oz</small></div>
    <div class="stat"><b>${total - regular}</b><small>Mega · 13.5 oz</small></div>
    <div class="stat"><b>${items.filter(r => r.qty === 0).length}</b><small>Products at 0</small></div>`;

  $("#stockList").innerHTML = items.length ? items.map(r => `
    <div class="stock-row ${r.qty === 0 ? "is-out" : ""}" data-id="${r.id}">
      <span class="stock-row__name">${esc(r.label)}</span>
      <button type="button" data-delta="-1" aria-label="Remove one">−</button>
      <span class="stock-row__qty">${r.qty}</span>
      <button type="button" data-delta="1" aria-label="Add one">+</button>
      <button type="button" class="rm" data-remove>Remove</button>
    </div>`).join("") : `<div class="empty">Nothing in stock yet. Use the form above to add your first count. 📦</div>`;

  $("#stockLog").innerHTML = stock.log.length ? stock.log.slice(0, 40).map(l => `
    <li>
      <span class="chg ${l.change > 0 ? "up" : "down"}">${l.change > 0 ? "+" : ""}${l.change}</span>
      <span>${esc(l.label)} → <b>${l.qty_after}</b></span>
      <span class="order__meta">${esc(l.reason)}${l.order_number ? " · " + esc(l.order_number) : ""} · ${when(l.created_at)}</span>
    </li>`).join("") : `<li class="order__meta">No changes yet.</li>`;
}

async function reloadStock() {
  stock = await api("/api/admin/inventory");
  renderStock();
  render(); // refresh "in stock" badges on orders
}

function showView(v) {
  view = v;
  document.querySelectorAll(".view-tab").forEach(b => b.classList.toggle("is-active", b.dataset.view === v));
  $("#ordersView").hidden = v !== "orders";
  $("#stockView").hidden = v !== "stock";
  $("#promoView").hidden = v !== "promos";
}
document.querySelector(".views").addEventListener("click", e => {
  const b = e.target.closest("[data-view]");
  if (b) showView(b.dataset.view);
});

// Stock form: same options as the shop, so counts match order items exactly
$("#sfFlavor").innerHTML = Object.keys(FLAVORS).map(f => `<option>${esc(f)}</option>`).join("");
$("#sfLevel").innerHTML = Array.from({ length: 10 }, (_, i) => `<option value="${i + 1}" ${i === 4 ? "selected" : ""}>${i + 1} / 10</option>`).join("");
function syncStockForm() {
  $("#sfLevelWrap").hidden = !SCALED_HEAT.includes($("#sfHeat").value);
  const healthOk = FLAVORS[$("#sfFlavor").value];
  $("#sfHealth").disabled = !healthOk;
  if (!healthOk) $("#sfHealth").checked = false;
  $("#sfHealthWrap").classList.toggle("is-off", !healthOk);
}
$("#sfFlavor").addEventListener("change", syncStockForm);
$("#sfHeat").addEventListener("change", syncStockForm);
syncStockForm();

$("#stockForm").addEventListener("submit", async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  const heat = f.get("heat");
  const mods = [
    SCALED_HEAT.includes(heat) ? `${heat} ${f.get("level")}/10` : heat,
    f.get("health") ? HEALTH : "",
  ].filter(Boolean).join(" · ");
  try {
    await api("/api/admin/inventory", {
      method: "PUT",
      body: JSON.stringify({ flavor: f.get("flavor"), size: f.get("size"), mods, qty: Number(f.get("qty")) }),
    });
    $("#sfMsg").textContent = "Saved ✓";
    setTimeout(() => ($("#sfMsg").textContent = ""), 2000);
    e.target.qty.value = "";
    await reloadStock();
  } catch (err) {
    if (err.message !== "unauthorized") $("#sfMsg").textContent = "⚠️ " + err.message;
  }
});

$("#stockList").addEventListener("click", async e => {
  const row = e.target.closest(".stock-row");
  if (!row) return;
  const id = row.dataset.id;
  try {
    if (e.target.dataset.delta) {
      await api(`/api/admin/inventory/${id}`, { method: "PATCH", body: JSON.stringify({ delta: Number(e.target.dataset.delta) }) });
    } else if (e.target.matches("[data-remove]")) {
      const name = row.querySelector(".stock-row__name").textContent;
      if (!confirm(`Remove "${name}" from the stock list?`)) return;
      await api(`/api/admin/inventory/${id}`, { method: "DELETE" });
    } else return;
    await reloadStock();
  } catch (err) {
    if (err.message !== "unauthorized") alert(err.message);
  }
});


// ============ PROMOTIONS (promoCredit kept in sync with app.js and the worker) ============
const round2 = n => Math.round(n * 100) / 100;
const rewardLabel = t => (t.type === "percent" ? `${t.value}%` : `$${t.value}`);
function promoCredit(tiers, credits, subtotal) {
  const sorted = [...tiers].sort((a, b) => b.min - a.min);
  const groups = [];
  if (!sorted.length || credits <= 0) return { total: 0, groups };
  const perCredit = subtotal / credits;
  const add = (t, bags) => groups.push({
    bags, label: rewardLabel(t),
    amount: t.type === "percent" ? round2(perCredit * bags * t.value / 100) : t.value,
  });
  let left = credits;
  const top = sorted[0];
  while (left >= top.min) { add(top, top.min); left -= top.min; }
  const rest = sorted.find(t => left >= t.min);
  if (rest) add(rest, left);
  return { total: round2(groups.reduce((s, g) => s + g.amount, 0)), groups };
}

function renderPromos() {
  $("#promoRows").innerHTML = promos.map((t, i) => `
    <div class="promo-row" data-i="${i}">
      <label>Bags needed <input type="number" data-k="min" min="1" max="500" step="1" value="${t.min}" required></label>
      <label>Reward
        <select data-k="type">
          <option value="amount" ${t.type === "amount" ? "selected" : ""}>$ credit</option>
          <option value="percent" ${t.type === "percent" ? "selected" : ""}>% of those bags</option>
        </select>
      </label>
      <label>${t.type === "percent" ? "Percent (%)" : "Amount ($)"} <input type="number" data-k="value" min="0.01" step="0.01" max="${t.type === "percent" ? 100 : 1000}" value="${t.value}" required></label>
      <button type="button" class="rm" data-rm-promo aria-label="Remove promotion">Remove</button>
    </div>`).join("") || `<p class="order__meta">No promotions — customers won't earn credit. Add one below.</p>`;
  renderPromoPreview();
}

function renderPromoPreview() {
  const tiers = promos.filter(t => t.min >= 1 && t.value > 0);
  if (!tiers.length) { $("#promoPreview").innerHTML = "<b>Preview:</b> no credit is earned."; return; }
  const counts = [...new Set([...tiers.map(t => t.min), 4, 10, 12, 14, 20])].sort((a, b) => a - b);
  $("#promoPreview").innerHTML = `<b>Preview</b> (regular $25 bags):<table>${counts.map(n => {
    const c = promoCredit(tiers, n, n * 25);
    return `<tr><td>${n} bags</td><td><b>${money(c.total)}</b> credit</td><td class="order__meta">${c.groups.map(g => `${g.bags} bags: ${esc(g.label)}`).join(" + ") || "—"}</td></tr>`;
  }).join("")}</table>`;
}

$("#promoRows").addEventListener("input", e => {
  const row = e.target.closest(".promo-row");
  if (!row || !e.target.dataset.k) return;
  const t = promos[row.dataset.i], k = e.target.dataset.k;
  t[k] = k === "type" ? e.target.value : Number(e.target.value);
  if (k === "type") renderPromos(); else renderPromoPreview();
});
$("#promoRows").addEventListener("click", e => {
  if (!e.target.matches("[data-rm-promo]")) return;
  promos.splice(e.target.closest(".promo-row").dataset.i, 1);
  renderPromos();
});
$("#promoAdd").addEventListener("click", () => {
  const next = Math.max(0, ...promos.map(t => t.min)) + 5;
  promos.push({ min: next, type: "amount", value: 10 });
  renderPromos();
});
$("#promoForm").addEventListener("submit", async e => {
  e.preventDefault();
  try {
    const res = await api("/api/admin/promos", { method: "PUT", body: JSON.stringify({ tiers: promos }) });
    promos = res.tiers;
    renderPromos();
    $("#promoMsg").textContent = "Saved ✓ — the website and checkout use these now";
    setTimeout(() => ($("#promoMsg").textContent = ""), 4000);
  } catch (err) {
    if (err.message !== "unauthorized") $("#promoMsg").textContent = "⚠️ " + err.message;
  }
});

// ============ CUSTOMER CREDIT ============
function renderCredits() {
  $("#creditList").innerHTML = credits.customers.length ? credits.customers.map(c => `
    <tr><td>${esc(c.email)}</td><td>${esc(c.phone)}</td><td class="amt" ${c.balance < 0 ? 'style="color:var(--hibiscus)" title="Credit was taken back after they spent it"' : ""}>${c.balance < 0 ? "−" + money(-c.balance) : money(c.balance)}</td><td class="order__meta">${when(c.last_change)}</td></tr>`).join("")
    : `<tr><td colspan="4" class="order__meta">No customer credit yet. It's added when an order that earns credit is marked Completed.</td></tr>`;
  const kinds = { earned: "Earned", used: "Used", adjust: "Adjusted" };
  $("#creditLog").innerHTML = credits.log.length ? credits.log.slice(0, 40).map(l => `
    <li>
      <span class="chg ${l.amount > 0 ? "up" : "down"}">${l.amount > 0 ? "+" : "−"}${money(Math.abs(l.amount))}</span>
      <span>${esc(l.email)}</span>
      <span class="order__meta">${kinds[l.kind] || esc(l.kind)}${l.order_number ? " · " + esc(l.order_number) : ""}${l.note && l.kind === "adjust" ? " · " + esc(l.note) : ""} · ${when(l.created_at)}</span>
    </li>`).join("") : `<li class="order__meta">No changes yet.</li>`;
}

$("#creditForm").addEventListener("submit", async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    const res = await api("/api/admin/credits", {
      method: "POST",
      body: JSON.stringify({ email: f.get("email"), phone: f.get("phone"), amount: Number(f.get("amount")), note: f.get("note") }),
    });
    $("#creditMsg").textContent = `Saved ✓ — balance is now ${money(res.balance)}`;
    e.target.amount.value = ""; e.target.note.value = "";
    credits = await api("/api/admin/credits");
    renderCredits();
  } catch (err) {
    if (err.message !== "unauthorized") $("#creditMsg").textContent = "⚠️ " + err.message;
  }
});

if (password) load();
