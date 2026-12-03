// ============ CONFIG (owner-editable) ============
const EMAIL = "orders@glowzjerky.com";

const SIZES = {
  regular: { label: "Regular", oz: "4.5 oz", price: 25, credits: 1 },
  large:   { label: "Mega",    oz: "13.5 oz", price: 70, credits: 3 },
};

const FLAVORS = [
  { name: "Korean BBQ",    desc: "Garlic, ginger, sesame", tag: "#1 Fave", health: false },
  { name: "Kiawe Smoke",   desc: "Island wood smoke",     tag: "#2 Fave", health: true },
  { name: "Teriyaki",      desc: "The family original",   tag: "#3 Fave", health: true },
  { name: "Original",      desc: "Classic & savory",       health: true },
  { name: "Hickory Smoke", desc: "Bold mainland smoke",    health: true },
  { name: "Char Siu",      desc: "Sweet & sticky",         health: false },
  { name: "Old Fashion",   desc: "Old-school peppery",     health: true },
  { name: "Mystery Bag",   desc: "Assorted surprise 🎁",   health: false },
];

const HEAT_LEVEL = { "": 0, "Black Pepper": 35, "Ghost Pepper": 75, "Carolina Reaper": 100 };

// Promotions: store credit toward the customer's NEXT order, counted in 4.5 oz bag credits (a Mega bag = 3).
// The owner edits these in the admin Promos tab; loadPromos() fetches them. These are only the fallback.
let PROMOS = [
  { min: 7, type: "amount", value: 25 },
  { min: 3, type: "percent", value: 5 },
];
let customerCredit = 0; // balance for the email + phone typed at checkout (see lookupCredit)
// Member pricing is off until customer accounts exist; set true and re-add #memberToggle to bring it back
const MEMBERS_ENABLED = false;
const FREE_DELIVERY_MIN = 4;
const FREE_SHIPPING_MIN = 8;

// Ready-to-sell stock, loaded from the owner's Stock tab (see loadInventory)
let INVENTORY = [];
let inventoryLoaded = false;

// ============ HELPERS ============
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const money = n => "$" + (Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, "");
const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const radio = name => $(`input[name="${name}"]:checked`)?.value ?? "";
const round2 = n => Math.round(n * 100) / 100;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// ============ PROMOTIONS (promoCredit kept in sync with worker/index.js) ============
const rewardLabel = t => (t.type === "percent" ? `${t.value}%` : `$${t.value}`);
// Stacking: as many top-tier groups as fit, then the leftover bags form one group at the best lower
// tier they reach. 12 bags with 7 → $25 and 3 → 5%: 7 bags ($25) + 5 bags (5% of those 5) = $31.25.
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
const groupText = g => g.label.endsWith("%") ? `${g.label} back on ${plural(g.bags, "bag")}` : `${g.label} for ${plural(g.bags, "bag")}`;

// Fewest extra regular bags that reach a new promotion level, and what the credit would be then
function nextPromo(credits, subtotal) {
  const sig = c => c.groups.map(g => g.label).join();
  const now = promoCredit(PROMOS, credits, subtotal);
  const top = Math.max(0, ...PROMOS.map(t => t.min));
  for (let k = 1; k <= top; k++) {
    const then = promoCredit(PROMOS, credits + k, subtotal + k * SIZES.regular.price);
    if (sig(then) !== sig(now) && then.total > now.total) return { k, total: then.total };
  }
  return null;
}

async function loadPromos() {
  try {
    const res = await fetch("/api/promos", { cache: "no-store" });
    if (res.ok) PROMOS = (await res.json()).tiers || PROMOS;
  } catch {} // no backend: keep the built-in offer
  renderOffers();
  renderCart();
}

// Announcement bar, deals strip and the stacking example all come from PROMOS
function renderOffers() {
  const sorted = [...PROMOS].sort((a, b) => b.min - a.min);
  const range = (t, i) => i === 0 ? `Every ${t.min} bags`
    : sorted[i - 1].min - 1 > t.min ? `${t.min}–${sorted[i - 1].min - 1} bags` : plural(t.min, "bag");
  const earn = t => t.type === "percent" ? `${t.value}% back` : `$${t.value} credit`;
  $$(".promo-text").forEach(el => {
    el.hidden = !sorted.length;
    el.textContent = `🎁 ${sorted.map((t, i) => `${range(t, i)}: ${earn(t)}`).join(" · ")} · credit stacks toward your next order`;
  });
  const old = $$("[data-promo-deal]");
  const strip = $(".deals");
  const anchor = strip.querySelector(".deal:not([data-promo-deal])");
  old.forEach(d => strip.removeChild(d));
  sorted.forEach((t, i) => {
    const d = document.createElement("div");
    d.className = "deal";
    d.dataset.promoDeal = "";
    d.innerHTML = `<div class="deal__big">${t.type === "percent" ? `${t.value}%<small>BACK</small>` : `$${t.value}<small>CREDIT</small>`}</div>
      <p><b>${range(t, i)}</b><br>${i === 0 ? "Toward your next order" : "Mix &amp; match flavors"}</p>`;
    strip.insertBefore(d, anchor);
  });
  const note = $("#promoNote");
  if (!sorted.length) { note.hidden = true; return; }
  const top = sorted[0], low = sorted[1];
  const n = top.min + (low ? Math.min(top.min - 1, low.min + 2) : top.min);
  const ex = promoCredit(PROMOS, n, n * SIZES.regular.price);
  note.hidden = false;
  note.textContent = `🎁 Credit stacks: ${n} bags earn ${money(ex.total)} toward your next order (${ex.groups.map(groupText).join(" + ")}). It's saved to your email & phone once your order is complete.`;
}

// Existing credit for the email + phone at checkout (both must match what they ordered with before)
async function lookupCredit() {
  const f = $("#checkout");
  const email = f.email.value.trim(), phone = f.phone.value;
  let balance = 0;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && phone.replace(/\D/g, "").length >= 7) {
    try {
      const res = await fetch("/api/credit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, phone }) });
      if (res.ok) balance = Number((await res.json()).balance) || 0;
    } catch {}
  }
  if (balance !== customerCredit) { customerCredit = balance; renderCart(); }
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("is-on");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("is-on"), 2200);
}

// ============ NAV ============
const burger = $("#burger");
burger.addEventListener("click", () => {
  const open = $("#navLinks").classList.toggle("is-open");
  burger.setAttribute("aria-expanded", open);
});
$$("#navLinks a").forEach(a => a.addEventListener("click", () => $("#navLinks").classList.remove("is-open")));
$("#year").textContent = new Date().getFullYear();

// ============ BUILDER ============
let current = { flavor: "Kiawe Smoke", qty: 1 };

function renderFlavors() {
  $("#flavorGrid").innerHTML = FLAVORS.map(f => `
    <button type="button" class="flavor ${f.name === current.flavor ? "is-on" : ""}" data-flavor="${f.name}">
      ${f.tag ? `<span class="flavor__tag">${f.tag}</span>` : ""}
      <b>${f.name}</b><small>${f.desc}</small>
    </button>`).join("");
}

// Ghost Pepper and Carolina Reaper get a 1–10 heat level
const SCALED_HEAT = ["Ghost Pepper", "Carolina Reaper"];
const HEAT_NAMES = ["", "A little tingle", "A little tingle", "Warming up", "Warming up", "Sweating now",
  "Sweating now", "Grab some water 🥵", "Grab some water 🥵", "Pure lava 🌋", "Pure lava 🌋"];
$("#heatDots").innerHTML = Array.from({ length: 10 }, (_, i) => `
  <label class="heat-dot" style="--i:${i}">
    <input type="radio" name="heatLevel" value="${i + 1}" ${i === 4 ? "checked" : ""}>
    <span>${i + 1}</span>
  </label>`).join("");

function heatText(heat) {
  return SCALED_HEAT.includes(heat) ? `${heat} ${radio("heatLevel")}/10` : heat;
}

function modsText(heat, health) {
  return [heatText(heat), health].filter(Boolean).join(" · ");
}

function updatePreview() {
  const size = SIZES[radio("size")];
  const heat = radio("heat");
  const flavor = FLAVORS.find(f => f.name === current.flavor);

  // Reduced sodium / sugar only for certain flavors
  const healthStep = $("#healthStep");
  healthStep.classList.toggle("is-disabled", !flavor.health);
  $$('input[name="health"]').forEach(i => { if (i.value) i.disabled = !flavor.health; });
  if (!flavor.health && radio("health")) $('input[name="health"][value=""]').checked = true;
  const health = radio("health");

  $("#pvFlavor").textContent = flavor.name;
  $("#pvMods").textContent = modsText(heat, health) || "Classic";
  $("#pvSize").textContent = size.oz;
  $("#bagPreview").classList.toggle("is-large", radio("size") === "large");
  const scaled = SCALED_HEAT.includes(heat);
  const level = Number(radio("heatLevel"));
  $("#heatScale").hidden = !scaled;
  $("#heatLevelVal").textContent = level;
  $("#heatLevelName").textContent = HEAT_NAMES[level];
  $$(".heat-dot").forEach((d, i) => d.classList.toggle("is-lit", i < level));
  $("#heatFill").style.width = (scaled ? level * 10 : HEAT_LEVEL[heat]) + "%";
  $("#qtyVal").textContent = current.qty;
  $("#addPrice").textContent = money(size.price * current.qty);
}

function popBag() {
  const b = $("#bagPreview");
  b.classList.remove("pop"); void b.offsetWidth; b.classList.add("pop");
}

$("#flavorGrid").addEventListener("click", e => {
  const btn = e.target.closest("[data-flavor]");
  if (!btn) return;
  current.flavor = btn.dataset.flavor;
  renderFlavors(); updatePreview(); popBag();
});
$$('input[name="size"], input[name="heat"], input[name="heatLevel"], input[name="health"]').forEach(i =>
  i.addEventListener("change", () => { updatePreview(); popBag(); }));
$("#qtyMinus").addEventListener("click", () => { current.qty = Math.max(1, current.qty - 1); updatePreview(); });
$("#qtyPlus").addEventListener("click", () => { current.qty = Math.min(50, current.qty + 1); updatePreview(); });

$("#addBtn").addEventListener("click", () => {
  addToCart({
    flavor: current.flavor, size: radio("size"),
    mods: modsText(radio("heat"), radio("health")),
    qty: current.qty, ready: false,
  });
  current.qty = 1; updatePreview();
});

$$("[data-quick]").forEach(b => b.addEventListener("click", () => {
  addToCart({ flavor: b.dataset.quick, size: "regular", mods: "", qty: 1, ready: false });
}));

// ============ CART ============
const cart = [];
const keyOf = i => [i.flavor, i.size, i.mods, i.ready].join("|");

function addToCart(item) {
  const existing = cart.find(c => keyOf(c) === keyOf(item));
  if (existing) existing.qty += item.qty; else cart.push({ ...item });
  renderCart();
  toast(`🤙 ${item.qty} × ${item.flavor} added`);
  const cb = $("#cartBtn");
  cb.classList.remove("bump"); void cb.offsetWidth; cb.classList.add("bump");
}

function calc() {
  const subtotal = cart.reduce((s, i) => s + SIZES[i.size].price * i.qty, 0);
  const credits = cart.reduce((s, i) => s + SIZES[i.size].credits * i.qty, 0);
  const bags = cart.reduce((s, i) => s + i.qty, 0);
  const largeSavings = cart.reduce((s, i) => s + (i.size === "large" ? 5 * i.qty : 0), 0);

  // Credit this order earns for next time (stacked), and credit they already have that comes off now
  const earned = promoCredit(PROMOS, credits, subtotal);
  const member = MEMBERS_ENABLED && !!$("#memberToggle")?.checked;
  const creditUsed = Math.min(customerCredit, subtotal);

  const ship = radio("ship");
  let shipLine = "Free", shipNote = "";
  if (ship === "pickup") {
    shipNote = "We'll text you a pickup spot on Oʻahu when it's ready.";
  } else if (ship === "delivery") {
    if (credits >= FREE_DELIVERY_MIN) shipNote = "🎉 You've unlocked free Oʻahu delivery!";
    else { shipLine = "TBD"; shipNote = `Add ${FREE_DELIVERY_MIN - credits} more bag${FREE_DELIVERY_MIN - credits > 1 ? "s" : ""} for free delivery. Smaller orders may still qualify if we're in your area.`; }
  } else {
    if (credits >= FREE_SHIPPING_MIN) shipNote = "🎉 You've unlocked free USA shipping!";
    else { shipLine = "Quoted"; shipNote = `Add ${FREE_SHIPPING_MIN - credits} more bag${FREE_SHIPPING_MIN - credits > 1 ? "s" : ""} for free USA shipping. Otherwise we'll quote shipping.`; }
  }

  const tip = radio("tip") === "custom"
    ? Math.max(0, Math.round(Number($("#tipCustom").value) * 100) / 100 || 0)
    : Number(radio("tip"));
  const total = round2(subtotal - creditUsed + tip);
  return { subtotal, credits, bags, largeSavings, earned, member, creditUsed, ship, shipLine, shipNote, tip, total };
}

function renderCart() {
  $("#cartCount").textContent = cart.reduce((s, i) => s + i.qty, 0);
  const empty = cart.length === 0;
  $("#cartEmpty").hidden = !empty;
  $("#checkout").hidden = empty;

  $("#cartList").innerHTML = cart.map((i, idx) => {
    const s = SIZES[i.size];
    return `<li class="cart-item">
      <b>${i.flavor}</b>
      <span class="cart-item__price">${money(s.price * i.qty)}</span>
      <small>${s.label} ${s.oz}${i.mods ? " · " + i.mods : ""}${i.ready ? " · ✅ Ready now" : " · ⏱️ 1–2 wks"}</small>
      <span class="cart-item__ctrl">
        <button type="button" data-dec="${idx}" aria-label="Decrease">−</button>
        <span>${i.qty}</span>
        <button type="button" data-inc="${idx}" aria-label="Increase">+</button>
        <button type="button" class="rm" data-rm="${idx}">remove</button>
      </span>
    </li>`;
  }).join("");

  if (empty) return;
  const t = calc();
  $("#shipNote").textContent = t.shipNote;
  $("#addressField").hidden = t.ship === "pickup";
  $("#addressField").required = t.ship !== "pickup";
  const customTip = radio("tip") === "custom";
  $("#tipCustomWrap").hidden = !customTip;
  $("#tipCustom").required = customTip;

  const creditRow = t.creditUsed ? `<div class="save"><span>Your GLOWZ credit 🎁</span><span>−${money(t.creditUsed)}</span></div>` : "";
  const next = nextPromo(t.credits, t.subtotal);
  let earnRow = t.earned.total
    ? `<div class="save"><span>🎁 Credit you'll earn for next time<br><small>${t.earned.groups.map(groupText).join(" + ")}</small></span><span>${money(t.earned.total)}</span></div>`
    : "";
  if (next) earnRow += `<span class="hint">Add ${plural(next.k, "more bag")} to earn ${money(next.total)} credit${t.earned.total ? " instead" : ""}</span>`;

  $("#totals").innerHTML = `
    <div><span>Subtotal (${t.credits} bag credit${t.credits > 1 ? "s" : ""})</span><span>${money(t.subtotal)}</span></div>
    ${t.largeSavings ? `<div class="save"><span>Mega-bag savings included</span><span>${money(t.largeSavings)}</span></div>` : ""}
    ${creditRow}
    <div><span>${{ pickup: "Pickup", delivery: "Oʻahu delivery", shipping: "USA shipping" }[t.ship]}</span><span>${t.shipLine}</span></div>
    ${t.tip ? `<div><span>Tip — mahalo! 💛</span><span>${money(t.tip)}</span></div>` : ""}
    <div class="grand"><span>Total</span><span>${money(t.total)}</span></div>
    ${earnRow}`;
}

$("#cartList").addEventListener("click", e => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.inc) {
    const item = cart[b.dataset.inc];
    const stock = item.ready && readyStockFor(item);
    if (stock && item.qty >= stock.qty) return toast("That's all we've got ready right now!");
    item.qty++;
  }
  if (b.dataset.dec) { const i = cart[b.dataset.dec]; i.qty > 1 ? i.qty-- : cart.splice(b.dataset.dec, 1); }
  if (b.dataset.rm) cart.splice(b.dataset.rm, 1);
  renderCart();
});
$("#checkout").addEventListener("change", e => {
  renderCart();
  if (e.target.name === "tip" && e.target.value === "custom") $("#tipCustom").focus();
});
$("#tipCustom").addEventListener("input", renderCart);
["email", "phone"].forEach(n => $("#checkout")[n].addEventListener("input", () => {
  clearTimeout(lookupCredit._t);
  lookupCredit._t = setTimeout(lookupCredit, 500);
}));

function openDrawer(on) {
  $("#drawer").classList.toggle("is-on", on);
  $("#overlay").classList.toggle("is-on", on);
  $("#drawer").setAttribute("aria-hidden", !on);
}
$("#cartBtn").addEventListener("click", () => openDrawer(true));
$("#drawerClose").addEventListener("click", () => openDrawer(false));
$("#overlay").addEventListener("click", () => openDrawer(false));
$$("[data-close]").forEach(a => a.addEventListener("click", () => openDrawer(false)));
document.addEventListener("keydown", e => { if (e.key === "Escape") { openDrawer(false); closeModal(); } });

// ============ CHECKOUT ============
function orderNumber() {
  const d = new Date();
  const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  return `GLZ-${ymd}-${Math.floor(1000 + Math.random() * 9000)}`;
}

// Saves the order to the database; resolves to the server's order (or null if unreachable)
async function saveOrder(f, t) {
  try {
    const res = await fetch("/api/orders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: f.get("name"), email: f.get("email"), phone: f.get("phone"), address: f.get("address"),
        fulfillment: t.ship, payment: f.get("pay"), member: t.member, tip: t.tip,
        website: f.get("website"),
        items: cart.map(({ flavor, size, mods, qty, ready }) => ({ flavor, size, mods, qty, ready })),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    if (res.status === 400) throw new Error(data.error || "Please check your order and try again.");
  } catch (err) {
    if (!(err instanceof TypeError)) throw err; // TypeError = network down / no backend
  }
  return null;
}

// Name, email and phone are required: catch blanks made of spaces and phones without enough digits
// (the server checks the same things; this just tells the customer right at the field)
const CONTACT_RULES = [
  ["name",  v => v.trim().length > 0, "Please enter your name"],
  ["email", v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()), "Please enter a valid email, e.g. you@example.com"],
  ["phone", v => { const d = v.replace(/\D/g, ""); return d.length >= 7 && d.length <= 15; }, "Please enter a phone number, e.g. 808-555-1234"],
];
function checkContact(form) {
  for (const [field, ok, msg] of CONTACT_RULES) form[field].setCustomValidity(ok(form[field].value) ? "" : msg);
  return form.reportValidity();
}
CONTACT_RULES.forEach(([field]) => $("#checkout")[field].addEventListener("input", e => e.target.setCustomValidity("")));

$("#checkout").addEventListener("submit", async e => {
  e.preventDefault();
  if (!checkContact(e.target)) return;
  const f = new FormData(e.target);
  const t = calc();
  const btn = $("#placeOrderBtn");
  const errBox = $("#checkoutError");
  errBox.hidden = true;
  btn.disabled = true; btn.textContent = "Placing order…";

  let saved;
  try {
    saved = await saveOrder(f, t);
  } catch (err) {
    errBox.textContent = "⚠️ " + err.message; errBox.hidden = false;
    btn.disabled = false; btn.textContent = "Place order";
    return;
  }
  btn.disabled = false; btn.textContent = "Place order";

  // If the server is unreachable, fall back to a local number and ask them to email it
  const num = saved?.orderNumber || orderNumber();
  if (saved) Object.assign(t, { creditUsed: saved.creditUsed, tip: saved.tip, total: saved.total,
    earned: { total: saved.creditEarned, groups: saved.creditGroups || [] } });
  const lines = cart.map(i => `${i.qty} × ${i.flavor} (${SIZES[i.size].label} ${SIZES[i.size].oz}${i.mods ? ", " + i.mods : ""})`);
  const shipLabel = { pickup: "Pickup", delivery: "Oʻahu delivery", shipping: "USA shipping" }[t.ship];

  const body = [
    `Order ${num}`, `Name: ${f.get("name")}`, `Email: ${f.get("email")}`, `Phone: ${f.get("phone")}`,
    t.ship !== "pickup" ? `Address: ${f.get("address")}` : "",
    "", ...lines, "",
    `Subtotal: ${money(t.subtotal)}`,
    t.creditUsed ? `GLOWZ credit used: -${money(t.creditUsed)}` : "",
    `${shipLabel}: ${t.shipLine}`,
    t.tip ? `Tip: ${money(t.tip)}` : "",
    `Total: ${money(t.total)}`,
    `Payment: ${f.get("pay")} on ${t.ship === "pickup" ? "pickup" : "delivery"}`,
    t.earned.total ? `Credit earned for next order: ${money(t.earned.total)} (${t.earned.groups.map(groupText).join(" + ")})` : "",
  ].filter(l => l !== "").join("\n");

  const mailto = `mailto:${EMAIL}?subject=${encodeURIComponent("GLOWZ order " + num)}&body=${encodeURIComponent(body)}`;
  $("#modalTitle").textContent = saved ? "Mahalo! Order received." : "Almost done — send it to us!";
  $("#modalNote").textContent = saved
    ? `We'll reach out to confirm. Made-to-order jerky is ready in about 1–2 weeks.${t.earned.total ? ` 🎁 You'll get ${money(t.earned.total)} in GLOWZ credit once it's complete — it comes off your next order when you use the same email and phone.` : ""}`
    : "We couldn't reach our order system just now. Tap the email link above so we get your order.";
  $("#orderNum").textContent = num;
  $("#orderSummary").innerHTML = `
    <ul>${lines.map(l => `<li>${escapeHtml(l)}</li>`).join("")}</ul>
    <b>Total: ${money(t.total)}</b> · ${shipLabel} · ${escapeHtml(f.get("pay"))}
    <p class="note"><a href="${mailto}">📩 ${saved ? "Email a copy of this order to GLOWZ" : "Email this order to GLOWZ"}</a></p>`;
  openDrawer(false);
  $("#modal").classList.add("is-on");
  $("#modal").setAttribute("aria-hidden", "false");

  cart.length = 0; e.target.reset(); customerCredit = 0; renderCart();
});
function closeModal() { $("#modal").classList.remove("is-on"); $("#modal").setAttribute("aria-hidden", "true"); }
$("#modalClose").addEventListener("click", closeModal);

// ============ AVAILABLE NOW ============
async function loadInventory() {
  try {
    const res = await fetch("/api/inventory");
    if (res.ok) INVENTORY = (await res.json()).items || [];
  } catch {} // no backend (e.g. opened as a plain file): show the made-to-order message
  inventoryLoaded = true;
  renderStock();
}

const readyStockFor = item => INVENTORY.find(s => s.flavor === item.flavor && s.size === item.size && s.mods === item.mods);

function renderStock() {
  if (!inventoryLoaded) {
    $("#stockGrid").innerHTML = `<div class="stock-empty"><p>Checking what's ready… 🔥</p></div>`;
    return;
  }
  if (!INVENTORY.length) {
    $("#stockGrid").innerHTML = `<div class="stock-empty">
      <b>Fresh out! 🔥</b>
      <p>The last ready-made batch got snapped up. Order made-to-order and it'll be yours in 1–2 weeks.</p>
      <a href="#shop" class="btn btn--lava btn--sm">Order made-to-order</a></div>`;
    return;
  }
  $("#stockGrid").innerHTML = INVENTORY.map((s, idx) => {
    const size = SIZES[s.size];
    const out = s.qty <= 0;
    return `<article class="stock">
      <span class="stock__status ${out ? "stock__status--out" : ""}">${out ? "Sold out" : "✅ Ready now"}</span>
      <h3>${escapeHtml(s.flavor)}</h3>
      <p>${size.label} ${size.oz}${s.mods ? " · " + escapeHtml(s.mods) : ""} · ${money(size.price)}<br>${out ? "Order made-to-order instead" : s.qty <= 3 ? `🔥 Only ${s.qty} left!` : `${s.qty} ready to go`}</p>
      <button class="btn btn--sm btn--lava" data-stock="${idx}" ${out ? "disabled" : ""}>Add to bag</button>
    </article>`;
  }).join("");
}
$("#stockGrid").addEventListener("click", e => {
  const b = e.target.closest("[data-stock]");
  if (!b) return;
  const s = INVENTORY[b.dataset.stock];
  const inCart = cart.filter(c => c.ready && readyStockFor(c) === s).reduce((n, c) => n + c.qty, 0);
  if (inCart >= s.qty) return toast("That's all we've got ready right now!");
  addToCart({ flavor: s.flavor, size: s.size, mods: s.mods, qty: 1, ready: true });
});

// ============ REVIEWS ============
let rating = 0;
$("#reviewFlavor").innerHTML = `<option value="">Which flavor?</option>` +
  FLAVORS.map(f => `<option>${f.name}</option>`).join("");
$$("#starInput button").forEach(b => {
  b.addEventListener("click", () => {
    rating = Number(b.dataset.v);
    $$("#starInput button").forEach(s => s.classList.toggle("is-on", Number(s.dataset.v) <= rating));
  });
});
$("#reviewForm").addEventListener("submit", e => {
  e.preventDefault();
  if (!rating) { $("#reviewMsg").textContent = "Tap the stars to pick a rating 🌟"; return; }
  $("#reviewMsg").textContent = "Mahalo! Your review will appear once it's approved. 🤙";
  e.target.reset(); rating = 0;
  $$("#starInput button").forEach(s => s.classList.remove("is-on"));
});

// ============ CONTACT ============
$("#contactForm").addEventListener("submit", e => {
  e.preventDefault();
  const f = new FormData(e.target);
  const body = `${f.get("message")}\n\n— ${f.get("name")} (${f.get("email")})`;
  location.href = `mailto:${EMAIL}?subject=${encodeURIComponent("Question from " + f.get("name"))}&body=${encodeURIComponent(body)}`;
  toast("Opening your email app… 📩");
});

// ============ SCROLL REVEAL ============
const io = new IntersectionObserver(entries => entries.forEach(en => {
  if (en.isIntersecting) { en.target.classList.add("is-in"); io.unobserve(en.target); }
}), { threshold: 0.15 });
$$(".podium__card, .step, .deal, .story__photo, .gens li, .review-form, .contact__form, .h2")
  .forEach(el => { el.classList.add("reveal"); io.observe(el); });

// ============ INIT ============
renderFlavors(); updatePreview(); renderOffers(); renderCart(); renderStock();
loadInventory(); loadPromos();
