import { api, esc, tnd, time, toast, showError, requireSession, mountTopbar, onLiveEvents, tabs, sunTrack, STATUS_STEPS, statusChip, paymentChip, isClosed, closureNote, CLOSED_LABELS } from './api.js';
import { createDeliveryMap, etaBadge } from './map.js';

const session = await requireSession('CUSTOMER');
mountTopbar(session, 'Customer');

const state = {
  restaurants: [], menu: null, cart: new Map(), view: 'today', requestKey: null,
  destinationLocation: null, tracking: null, trackingOrderId: null,
  today: null, todayLoading: false, todayError: null, lastMomentCode: null,
};
let activeMap = null;
let mapBox = null; // the element activeMap draws in
let todayTimer = null;
const $ = (s) => document.querySelector(s);

const select = tabs((name) => {
  state.view = name;
  $('#cartbar').hidden = true;
  if (name !== 'orders' && activeMap) {
    activeMap.destroy();
    activeMap = null;
    state.trackingOrderId = null;
  }
  if (name === 'today') loadToday();
  if (name === 'restaurants') loadRestaurants();
  if (name === 'orders') loadOrders();
});

function show(view) {
  state.view = view;
  for (const v of document.querySelectorAll('[data-view]')) v.hidden = v.dataset.view !== view;
  updateCartBar();
  window.scrollTo(0, 0);
}

// ---------- Lunch Clock (ADR-0011 / US-44, US-45) ----------
function minutesText(mins) {
  if (mins <= 0) return 'less than a minute';
  if (mins === 1) return '1 minute';
  if (mins < 60) return `${mins} minutes`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} hour${h === 1 ? '' : 's'}`;
}

function openRestaurant(restaurants) {
  return restaurants.find((r) => r.orderingOpen) || restaurants[0] || null;
}

function scheduleTodayRefresh() {
  if (todayTimer) { clearTimeout(todayTimer); todayTimer = null; }
  const t = state.today;
  if (!t) return;
  const opens = (t.restaurants || []).filter((r) => r.orderingOpen && typeof r.minutesLeft === 'number');
  if (!opens.length) return;
  const min = Math.max(0, Math.min(...opens.map((r) => r.minutesLeft)));
  // Ask server again at zero (or soon after). Display countdown is not authoritative.
  const ms = (min + 1) * 60 * 1000;
  todayTimer = setTimeout(() => { if (state.view === 'today') loadToday(); }, Math.min(ms, 60 * 60 * 1000));
}

function announceMoment(code) {
  if (!code || state.lastMomentCode === code) return;
  state.lastMomentCode = code;
  const el = $('#today-live');
  if (el) el.textContent = `Updated: ${code.replace(/_/g, ' ').toLowerCase()}`;
}

function todayPlaceholder(msg) {
  return `<div class="panel today-card"><p class="muted" style="margin:0">${esc(msg)}</p></div>`;
}

function todayErrorCard() {
  return `<div class="panel today-card"><h2>Could not load right now</h2><p class="muted">Check your connection and try again.</p><button class="secondary" id="today-retry">Try again</button></div>`;
}

function usualBlock(today) {
  const u = today.usual;
  if (!u) return '';
  const rest = (today.restaurants || []).find((r) => r.restaurantId === u.restaurant?.restaurantId);
  const closed = !rest || !rest.orderingOpen;
  const items = (u.items || []).map((i) => `<li>${i.quantity} x ${esc(i.name)} <span class="muted">(${tnd(i.unitPrice)}${!i.available ? ', unavailable now' : ''})</span></li>`).join('');
  const leftOut = [...(u.unavailableItems || []), ...(u.removedItems || [])];
  return `<div class="today-usual">
    <h3 style="margin:0 0 .25rem">Your usual</h3>
    <p class="muted" style="margin:0">From ${esc(u.restaurant?.name || '')}</p>
    <ul>${items || '<li class="muted">No items available from last time.</li>'}</ul>
    ${leftOut.length ? `<p class="muted today-note">Left out this time: ${leftOut.map(esc).join(', ')}.</p>` : ''}
    ${closed ? '<p class="muted today-note">This restaurant is closed for ordering now.</p>' : `<div class="today-actions"><button id="fill-usual">Fill my cart</button><button class="secondary" id="today-see-menus">See the menus</button></div>`}
    <div id="usual-confirm" hidden class="panel" style="margin-top:.75rem"></div>
  </div>`;
}

function actionButtons(html) { return html ? `<div class="today-actions">${html}</div>` : ''; }

function renderToday() {
  const root = $('#today-card');
  const more = $('#today-more');
  if (state.todayError) {
    root.innerHTML = todayErrorCard();
    $('#today-retry')?.addEventListener('click', loadToday);
    more.innerHTML = '';
    return;
  }
  const t = state.today;
  if (!t) { root.innerHTML = todayPlaceholder('Loading your lunch...'); more.innerHTML = ''; return; }
  const m = t.moment || { code: 'NO_RESTAURANT' };
  const restaurants = t.restaurants || [];
  const open = openRestaurant(restaurants);
  const order = (t.orders || []).find((o) => o.orderId === m.orderId) || (t.orders || [])[0] || null;
  const minutes = open?.orderingOpen ? open.minutesLeft : 0;
  const deadlineLine = open ? (open.orderingOpen ? `Ordering closes at ${esc(open.orderingDeadline)} (about ${esc(minutesText(minutes))} left).` : `Ordering closed at ${esc(open.orderingDeadline)}.`) : '';

  let html = '';
  if (m.code === 'NO_RESTAURANT') {
    html = `<div class="empty"><h2>No restaurant yet</h2><p>Ask a restaurant to register you in person. You will then see it here.</p></div>`;
  } else if (m.code === 'ORDERING_OPEN') {
    const hasUsual = t.usual && (t.usual.items || []).some((i) => i.available);
    if (hasUsual) {
      html = `<div class="panel today-card"><p class="today-kicker">Lunch clock</p><h1>Your usual?</h1><p class="muted">${esc(deadlineLine)}</p>${usualBlock(t)}</div>`;
    } else {
      html = `<div class="panel today-card"><p class="today-kicker">Lunch clock</p><h1>What's for lunch?</h1><p class="muted">${esc(deadlineLine)}</p>${actionButtons('<button id="today-see-menus">See the menus</button>')}</div>`;
    }
  } else if (m.code === 'ORDERED') {
    html = `<div class="panel today-card"><p class="today-kicker">Lunch clock</p><h1>You're set for noon</h1><p class="muted">Order ${esc(order?.orderId || '')} ${order ? 'is confirmed.' : ''} ${esc(deadlineLine)}</p>${order ? `<p>${order.items.map((i) => `${i.quantity} x ${esc(i.name)}`).join(', ')}</p>` : ''}${order?.cancellable ? actionButtons('<button class="danger" id="today-cancel">Cancel order</button>') : ''}<div id="today-cancel-box"></div></div>`;
  } else if (m.code === 'PREPARING') {
    html = `<div class="panel today-card"><p class="today-kicker">Lunch clock</p><h1>Your lunch is being prepared</h1><p class="muted">Order ${esc(order?.orderId || '')} is in the kitchen.</p></div>`;
  } else if (m.code === 'PACKED') {
    const bag = order?.bagNumber ? ` Bag number: <strong>${esc(String(order.bagNumber))}</strong>.` : '';
    html = `<div class="panel today-card"><p class="today-kicker">Lunch clock</p><h1>Packed and waiting to leave</h1><p class="muted">Your order is ready for pickup by the courier.${bag}</p></div>`;
  } else if (m.code === 'ON_THE_WAY') {
    const stopMsg = order?.stop ? `You are stop ${order.stop.number} of ${order.stop.total}.` : 'Your courier is on the way.';
    html = `<div class="panel today-card"><p class="today-kicker">Lunch clock</p><h1>On the way</h1><p class="muted">${esc(stopMsg)}</p>${actionButtons('<button id="today-see-map">See the map</button>')}</div>`;
  } else if (m.code === 'DELIVERED') {
    html = `<div class="panel today-card"><p class="today-kicker">Lunch clock</p><h1>Enjoy your lunch</h1><p class="muted">Order ${esc(order?.orderId || '')} was delivered.</p></div>`;
  } else if (m.code === 'ENDED') {
    const reason = m.reason ? esc(m.reason) : 'This order did not go ahead.';
    const again = m.orderingOpen ? actionButtons('<button id="today-order-again">Order again</button><button class="secondary" id="today-see-menus">See the menus</button>') : '';
    html = `<div class="panel today-card"><p class="today-kicker">Lunch clock</p><h1>Something changed</h1><p>${reason}</p><p class="muted">${esc(deadlineLine)}</p>${again}</div>`;
  } else if (m.code === 'CLOSED') {
    html = `<div class="panel today-card"><p class="today-kicker">Lunch clock</p><h1>Ordering is closed for today</h1><p class="muted">${esc(deadlineLine || 'Come back tomorrow morning.')}</p>${actionButtons('<button class="secondary" id="today-see-menus">See the menu</button>')}</div>`;
  } else {
    html = `<div class="panel today-card"><p class="today-kicker">Lunch clock</p><h1>What's for lunch?</h1><p class="muted">${esc(deadlineLine)}</p>${actionButtons('<button id="today-see-menus">See the menus</button>')}</div>`;
  }

  root.innerHTML = html;
  wireTodayActions(t, order);

  const others = (t.orders || []).filter((o) => !m.orderId || o.orderId !== m.orderId);
  if (others.length) {
    more.innerHTML = `<h2 style="margin:1.25rem 0 .5rem;font-size:1.1rem">Other orders today</h2>` + others.map((o) => `<article class="order-card" style="padding:.75rem 1rem"><div style="display:flex;justify-content:space-between;gap:.75rem;align-items:start"><div><strong>${esc(o.orderId)}</strong><div class="muted">${o.items.map((i) => `${i.quantity} x ${esc(i.name)}`).join(', ')}</div></div>${statusChip(o.status)}</div></article>`).join('');
  } else {
    more.innerHTML = '';
  }
  announceMoment(m.code);
}

function wireTodayActions(today, order) {
  $('#today-retry')?.addEventListener('click', loadToday);
  $('#today-see-menus')?.addEventListener('click', () => select('restaurants'));
  $('#today-see-map')?.addEventListener('click', () => select('orders'));
  $('#today-order-again')?.addEventListener('click', () => select('restaurants'));
  $('#fill-usual')?.addEventListener('click', () => startFillUsual(today));
  $('#today-cancel')?.addEventListener('click', () => {
    if (!order) return;
    const box = $('#today-cancel-box');
    box.innerHTML = `<div class="confirm-row" style="margin-top:.75rem"><span>Cancel order ${esc(order.orderId)}?</span><button class="danger small" id="today-cancel-yes">Yes, cancel it</button><button class="secondary small" id="today-cancel-no">Keep my order</button></div>`;
    box.querySelector('#today-cancel-no').addEventListener('click', () => { box.innerHTML = ''; });
    box.querySelector('#today-cancel-yes').addEventListener('click', async (e) => {
      e.target.disabled = true;
      try {
        const res = await api(`/customer/orders/${encodeURIComponent(order.orderId)}/cancel`, { method: 'POST' });
        toast(res.order?.paymentMethod === 'E_PAYMENT' ? `Order ${order.orderId} cancelled. Your payment is refunded.` : `Order ${order.orderId} cancelled.`);
      } catch (err) { showError(err); }
      loadToday();
    });
  });
}

async function startFillUsual(today) {
  const usual = today?.usual;
  if (!usual) return;
  const restaurant = (today.restaurants || []).find((r) => r.restaurantId === usual.restaurant?.restaurantId);
  if (!restaurant || !restaurant.orderingOpen) { toast('This restaurant is closed for ordering now.', 'error'); return; }
  const available = (usual.items || []).filter((i) => i.available && i.quantity > 0);
  const leftOut = [...(usual.unavailableItems || []), ...(usual.removedItems || []), ...(usual.items || []).filter((i) => !i.available).map((i) => i.name)];
  if (!available.length) { toast('None of your usual items are available right now.', 'error'); return; }

  const doFill = async () => {
    try {
      const menu = await api(`/customer/restaurants/${encodeURIComponent(restaurant.restaurantId)}/menu`);
      state.menu = menu;
      state.requestKey = crypto.randomUUID();
      state.cart.clear();
      for (const item of available) {
        const menuItem = menu.items.find((m) => m.menuItemId === item.menuItemId);
        if (menuItem && menuItem.available) state.cart.set(menuItem.menuItemId, Math.min(50, item.quantity));
      }
      state.destinationLocation = null;
      renderMenu();
      show('menu');
      if (leftOut.length) toast(`Left out: ${[...new Set(leftOut)].join(', ')}`);
      else toast('Your usual is in the cart. Review and place the order.');
    } catch (err) { showError(err); }
  };

  if (state.cart.size > 0) {
    const box = $('#usual-confirm');
    box.hidden = false;
    box.innerHTML = `<p style="margin:0 0 .75rem"><strong>Replace the cart?</strong> You already have items in your cart.</p><div class="actions"><button id="usual-replace">Replace cart</button><button class="secondary" id="usual-keep">Keep current cart</button></div>`;
    box.querySelector('#usual-keep').addEventListener('click', () => { box.hidden = true; box.innerHTML = ''; });
    box.querySelector('#usual-replace').addEventListener('click', () => { box.hidden = true; doFill(); });
    return;
  }
  await doFill();
}

async function loadToday() {
  state.todayLoading = true;
  state.todayError = null;
  renderToday();
  try {
    const data = await api('/customer/today');
    state.today = data;
    state.todayError = null;
    // keep restaurants in state for existing flows
    if (Array.isArray(data.restaurants)) state.restaurants = data.restaurants;
    scheduleTodayRefresh();
  } catch (err) {
    state.todayError = err;
  } finally {
    state.todayLoading = false;
    if (state.view === 'today') renderToday();
  }
}

// ---------- restaurants (FR-05) ----------
async function loadRestaurants() {
  try {
    const { restaurants } = await api('/customer/restaurants');
    state.restaurants = restaurants;
    $('#restaurant-list').innerHTML = restaurants.length
      ? `<h1>Where would you like lunch from today?</h1>` + restaurants.map((r) => `
        <button class="restaurant-card" data-id="${esc(r.restaurantId)}">
          <h3>${esc(r.name)}</h3>
          <p class="muted">${esc([r.address, r.zone].filter(Boolean).join(' · '))}</p>
          ${sunTrack(r)}
        </button>`).join('')
      : `<div class="empty"><h2>No restaurant yet</h2><p>Ask a restaurant to register you in person. You will then see it here.</p></div>`;
    for (const b of document.querySelectorAll('.restaurant-card')) b.addEventListener('click', () => openMenu(b.dataset.id));
  } catch (err) {
    showError(err);
  }
}

// ---------- menu (FR-06, FR-08, FR-09, FR-10) ----------
async function openMenu(restaurantId) {
  try {
    const menu = await api(`/customer/restaurants/${encodeURIComponent(restaurantId)}/menu`);
    if (!state.menu || state.menu.restaurant.restaurantId !== restaurantId) state.cart.clear();
    state.menu = menu;
    state.requestKey = crypto.randomUUID();
    renderMenu();
    show('menu');
  } catch (err) {
    showError(err);
  }
}

function renderMenu() {
  const { restaurant, items } = state.menu;
  $('#menu-title').textContent = restaurant.name;
  $('#menu-deadline').innerHTML = sunTrack(restaurant);
  const closed = !restaurant.orderingOpen;
  $('#menu-items').innerHTML = items.map((i) => {
    const q = state.cart.get(i.menuItemId) || 0;
    const canOrder = i.available && !closed;
    return `<div class="menu-item ${i.available ? '' : 'unavailable'}">
      <div>
        <div class="name">${esc(i.name)}</div>
        <div class="muted">${esc(i.description)}</div>
        <div class="price">${tnd(i.price)} ${i.available ? '' : '<span class="chip bad">Unavailable today</span>'}</div>
      </div>
      <div class="qty" aria-label="Quantity of ${esc(i.name)}">
        <button class="secondary" data-dec="${esc(i.menuItemId)}" ${q === 0 ? 'disabled' : ''} aria-label="Remove one">−</button>
        <output>${q}</output>
        <button data-inc="${esc(i.menuItemId)}" ${canOrder ? '' : 'disabled'} aria-label="Add one">+</button>
      </div>
    </div>`;
  }).join('');
  for (const b of document.querySelectorAll('[data-inc]')) b.addEventListener('click', () => changeQty(b.dataset.inc, 1));
  for (const b of document.querySelectorAll('[data-dec]')) b.addEventListener('click', () => changeQty(b.dataset.dec, -1));
  updateCartBar();
}

function changeQty(id, delta) {
  const next = Math.max(0, Math.min(50, (state.cart.get(id) || 0) + delta));
  if (next === 0) state.cart.delete(id);
  else state.cart.set(id, next);
  renderMenu();
}

function cartLines() {
  return [...state.cart.entries()].map(([id, quantity]) => {
    const item = state.menu.items.find((i) => i.menuItemId === id);
    return { item, quantity, lineTotal: item.priceMillimes * quantity };
  });
}

function updateCartBar() {
  const lines = state.menu ? cartLines() : [];
  const count = lines.reduce((s, l) => s + l.quantity, 0);
  const total = lines.reduce((s, l) => s + l.lineTotal, 0) / 1000;
  $('#cartbar').hidden = !(state.view === 'menu' && count > 0);
  $('#cart-sum').textContent = `${count} item${count === 1 ? '' : 's'}, ${tnd(total)}`;
}

// ---------- checkout (FR-11, FR-12, FR-25) ----------
function renderCheckout() {
  const { restaurant } = state.menu;
  const lines = cartLines();
  const total = lines.reduce((s, l) => s + l.lineTotal, 0) / 1000;
  $('#checkout-restaurant').textContent = `From ${restaurant.name}, delivered at lunchtime today`;
  $('#checkout-lines').innerHTML = lines.map((l) => `<tr><td>${l.quantity} x ${esc(l.item.name)}</td><td>${tnd(l.lineTotal / 1000)}</td></tr>`).join('')
    + `<tr class="total"><td>Total</td><td>${tnd(total)}</td></tr>`;
  const labels = { CASH_ON_DELIVERY: ['Cash on delivery', 'Pay the delivery person when your lunch arrives'], E_PAYMENT: ['E-payment', 'Paid now through the payment provider (sandbox in this demo)'] };
  $('#methods').innerHTML = restaurant.paymentMethods.map((m, i) => `
    <label class="method"><input type="radio" name="method" value="${m}" ${i === 0 ? 'checked' : ''}>
      <span><strong>${labels[m][0]}</strong><br><small>${labels[m][1]}</small></span></label>`).join('');
  $('#checkout-deadline').textContent = restaurant.orderingOpen
    ? `Ordering for today closes at ${restaurant.orderingDeadline}. You can still place this order.`
    : `Ordering closed at ${restaurant.orderingDeadline}.`;
  $('#place-order').disabled = !restaurant.orderingOpen;
  show('checkout');
}

async function placeOrder() {
  const button = $('#place-order');
  button.disabled = true;
  const paymentMethod = document.querySelector('input[name="method"]:checked').value;
  try {
    const { order } = await api('/customer/orders', {
      method: 'POST',
      headers: { 'Idempotency-Key': state.requestKey },
      body: {
        restaurantId: state.menu.restaurant.restaurantId,
        items: [...state.cart.entries()].map(([menuItemId, quantity]) => ({ menuItemId, quantity })),
        paymentMethod,
        ...(state.destinationLocation ? { destinationLocation: state.destinationLocation } : {}),
      },
    });
    state.cart.clear();
    state.destinationLocation = null;
    toast(`Order ${order.orderId} placed. Total ${tnd(order.total)}.`);
    select('orders');
  } catch (err) {
    showError(err);
    if (err.code === 'ORDER-001' || err.code === 'ORDER-002') openMenu(state.menu.restaurant.restaurantId);
  } finally {
    button.disabled = false;
  }
}

// ---------- my orders (FR-24, live) ----------
function progress(status) {
  const index = STATUS_STEPS.findIndex(([s]) => s === status);
  return `<ol class="progress">${STATUS_STEPS.map(([, label], i) =>
    `<li class="${i < index || status === 'DELIVERED' ? 'done' : i === index ? 'current' : ''}">${esc(label)}</li>`).join('')}</ol>`;
}

function cancelControl(o) {
  if (!o.cancellable) return '';
  return `<div class="confirm-row" data-cancel-box="${esc(o.orderId)}">
    <button class="danger small" data-cancel="${esc(o.orderId)}">Cancel order</button>
    <span class="muted">Possible until the ordering deadline, ${time(o.deadlineSnapshot)}</span>
  </div>`;
}

function orderCard(o, flashId) {
  return `<article class="order-card ${o.orderId === flashId ? 'flash' : ''}" id="o-${esc(o.orderId)}">
    <header><span class="order-id">${esc(o.orderId)}</span>${statusChip(o.status)}</header>
    <p class="muted">${esc(o.restaurantName)}, ordered at ${time(o.createdAt)}</p>
    <p>${o.items.map((i) => `${i.quantity} x ${esc(i.name)}`).join(', ')}</p>
    <p><strong>${tnd(o.total)}</strong> ${paymentChip(o.paymentMethod, o.paymentStatus)}</p>
    ${o.delivery ? `<p class="muted">Delivery person: ${esc(o.delivery.deliveryPersonName)}${o.delivery.completedAt ? `, delivered at ${time(o.delivery.completedAt)}` : ''}</p>` : ''}
    ${isClosed(o.status) ? closureNote(o.closure) : progress(o.status)}
    ${o.status === 'OUT_FOR_DELIVERY' && o.stop && !o.stop.isCurrent
      ? `<div class="panel" style="margin-top:.75rem"><strong>On the way.</strong> You are stop ${o.stop.number} of ${o.stop.total}.<p class="muted" style="margin:.35rem 0 0">Live position and ETA will appear when your stop is next.</p></div>`
      : (o.status === 'OUT_FOR_DELIVERY' && (!state.trackingOrderId || state.trackingOrderId === o.orderId)
      ? `<div class="tracking-panel" data-tracking="${esc(o.orderId)}">
          <div class="tracking-head"><strong>${o.stop?.isCurrent ? 'You are the next stop' : 'Follow your delivery'}</strong><span class="eta-slot">${state.trackingOrderId === o.orderId ? etaBadge(state.tracking) : ''}</span></div>
          <div class="delivery-map" data-tracking-map="${esc(o.orderId)}"></div>
          <small class="muted" style="padding:.35rem .75rem;display:block" data-tracking-attribution>OpenMapTiles / OpenStreetMap contributors</small>
        </div>` : '')}
    ${cancelControl(o)}
  </article>`;
}

async function loadOrders(flashId) {
  try {
    const { orders } = await api('/customer/orders');
    const today = new Date().toLocaleDateString('en-CA');
    const current = orders.filter((o) => o.serviceDate === today);
    const earlier = orders.filter((o) => o.serviceDate !== today).slice(0, 8);
    $('#order-list').innerHTML = `<h1>Today's lunch</h1>`
      + (current.length ? current.map((o) => orderCard(o, flashId)).join('')
        : `<div class="empty"><p>You have not ordered for today yet. Pick a restaurant and order before its deadline.</p></div>`)
      + (earlier.length ? `<h3 style="margin-top:2rem">Earlier orders</h3><table class="data">${earlier.map((o) => `
          <tr><td><strong>${esc(o.orderId)}</strong><br><span class="muted">${esc(o.serviceDate)}, ${esc(o.restaurantName)}</span></td>
          <td>${o.items.map((i) => `${i.quantity} x ${esc(i.name)}`).join(', ')}${isClosed(o.status) ? `<br>${statusChip(o.status)}` : ''}</td><td class="num">${tnd(o.total)}</td></tr>`).join('')}</table>` : '');
    wireCancel();
    mountOrderTracking();
  } catch (err) {
    showError(err);
  }
}

function clearTracking() {
  if (activeMap) activeMap.destroy();
  activeMap = null;
  state.trackingOrderId = null;
  state.tracking = null;
}

async function mountOrderTracking() {
  const panel = document.querySelector('[data-tracking]');
  if (!panel) { clearTracking(); return; }
  const id = panel.dataset.tracking;
  if (activeMap && state.trackingOrderId === id) { panel.querySelector('[data-tracking-map]').replaceWith(mapBox); return; }
  if (activeMap) activeMap.destroy();
  activeMap = null;
  state.trackingOrderId = id;
  try {
    const { tracking } = await api(`/customer/orders/${encodeURIComponent(id)}/tracking`);
    if (!panel.isConnected) return;
    if (state.trackingOrderId !== id || state.view !== 'orders') return;
    state.tracking = tracking;
    panel.querySelector('.eta-slot').innerHTML = etaBadge(tracking);
    if (tracking.attribution) panel.querySelector('[data-tracking-attribution]').textContent = tracking.attribution;
    mapBox = panel.querySelector('[data-tracking-map]');
    activeMap = createDeliveryMap(mapBox, tracking);
  } catch {
    panel.querySelector('[data-tracking-map]').innerHTML = '<div class="map-fallback"><strong>Map unavailable</strong></div>';
  }
}

function applyLocationEvent(event) {
  if (event.orderId !== state.trackingOrderId || !state.tracking) return;
  state.tracking = { ...state.tracking, live: true, courier: { lat: event.latitude, lng: event.longitude, at: event.at }, etaMinutes: event.etaMinutes ?? state.tracking.etaMinutes };
  const panel = document.querySelector('[data-tracking]');
  if (panel) panel.querySelector('.eta-slot').innerHTML = etaBadge(state.tracking);
  if (activeMap) activeMap.update(state.tracking);
  refreshRoute(event.orderId);
}

async function refreshRoute(orderId) {
  try {
    const { tracking } = await api(`/customer/orders/${encodeURIComponent(orderId)}/tracking`);
    const outdated = !activeMap || state.trackingOrderId !== orderId || (tracking.courier?.at || '') < (state.tracking?.courier?.at || '');
    if (outdated) return;
    state.tracking = tracking;
    activeMap.update(tracking);
  } catch { /* pin already moved */ }
}

function wireCancel() {
  for (const b of document.querySelectorAll('[data-cancel]')) {
    b.addEventListener('click', () => {
      const id = b.dataset.cancel;
      const box = document.querySelector(`[data-cancel-box="${CSS.escape(id)}"]`);
      box.innerHTML = `<span>Cancel order ${esc(id)}?</span>
        <button class="danger small" data-cancel-yes>Yes, cancel it</button>
        <button class="secondary small" data-cancel-no>Keep my order</button>`;
      box.querySelector('[data-cancel-no]').addEventListener('click', () => loadOrders());
      box.querySelector('[data-cancel-yes]').addEventListener('click', async (e) => {
        e.target.disabled = true;
        try {
          const { order } = await api(`/customer/orders/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
          toast(order.paymentMethod === 'E_PAYMENT' ? `Order ${id} cancelled. Your payment is refunded.` : `Order ${id} cancelled.`);
        } catch (err) { showError(err); }
        loadOrders();
      });
    });
  }
}

const statusName = (status) => CLOSED_LABELS[status] || (STATUS_STEPS.find(([s]) => s === status) || [null, status])[1];

onLiveEvents((type, event) => {
  if (type === 'DeliveryLocationUpdated') { applyLocationEvent(event); return; }
  if (state.view === 'orders') loadOrders(event.orderId);
  if (state.view === 'today') loadToday();
  if (type === 'OrderStatusChanged') toast(`Order ${event.orderId}: ${statusName(event.status)}`);
});

window.addEventListener('online', () => { if (state.view === 'today') loadToday(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && state.view === 'today') loadToday(); });

$('#share-checkout-location').addEventListener('click', () => {
  if (!navigator.geolocation) { toast('This browser cannot share your location.', 'error'); return; }
  navigator.geolocation.getCurrentPosition(
    (position) => { state.destinationLocation = { latitude: position.coords.latitude, longitude: position.coords.longitude }; $('#checkout-location-status').textContent = 'Location attached to this order'; },
    () => toast('Location unavailable. Your workplace address will be used instead.', 'error'),
    { enableHighAccuracy: true, timeout: 10000 },
  );
});

$('#back').addEventListener('click', () => select('restaurants'));
$('#back-to-menu').addEventListener('click', () => { renderMenu(); show('menu'); });
$('#review').addEventListener('click', renderCheckout);
$('#place-order').addEventListener('click', placeOrder);

select('today');
