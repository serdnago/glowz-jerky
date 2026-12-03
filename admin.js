// GLOWZ owner orders dashboard — talks to /api/admin/* with the admin password
const STATUSES = ["New", "Preparing", "Ready", "Completed", "Canceled"];
const SHIP = { pickup: "🤙 Pickup", delivery: "🏝️ Oʻahu delivery", shipping: "📦 USA shipping" };

const $ = s => document.querySelector(s);
const money = n => "$" + Number(n).toFixed(2).replace(/\.00$/, "");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const when = iso => new Date(iso).toLocaleString("en-US", { timeZone: "Pacific/Honolulu", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

let password = "";
try { password = sessionStorage.getItem("glowzAdmin") || ""; } catch {}
let orders = [];
let filter = "Open";
let justChanged = null; // order whose status was just changed: stays visible with notify buttons lit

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
    Completed: `Mahalo ${first} for your GLOWZ Jerky order ${n}! Hope you love it 🤙 We'd love a review: ${location.origin}/#reviews`,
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
    ({ orders } = await api("/api/admin/orders?limit=500"));
    $("#login").hidden = true;
    $("#admin").hidden = false;
    $("#updated").textContent = "Updated " + new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    render();
  } catch (err) {
    if (err.message !== "unauthorized") $("#updated").textContent = "⚠️ " + err.message;
  }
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
      <ul>${o.items.map(i => `<li><b>${i.qty} ×</b> ${esc(i.flavor)} — ${esc(i.sizeLabel)}${i.mods ? " · " + esc(i.mods) : ""}${i.ready ? " · ✅ ready stock" : ""}</li>`).join("")}</ul>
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
        <div><span>Subtotal:</span> ${money(o.subtotal)}${o.discount ? ` − ${money(o.discount)} (${esc(o.promo)})` : ""}${o.tip ? ` + ${money(o.tip)} tip` : ""}</div>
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
    await api(`/api/admin/orders/${num}`, { method: "PATCH", body: JSON.stringify({ status }) });
    orders.find(o => o.order_number === num).status = status;
    justChanged = num;
    render();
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

if (password) load();
