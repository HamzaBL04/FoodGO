import { api, bagLabel, esc, tnd, time, toast, showError, requireSession, mountTopbar, onLiveEvents, tabs, STATUS_STEPS, paymentChip, statusChip, isClosed, closureNote, reasonOptions, REJECT_REASONS } from './api.js';
import { kitchenDay } from './kitchen.js';

const session = await requireSession('STAFF');
mountTopbar(session);
const R = `/restaurants/${encodeURIComponent(session.restaurantId)}`;
const $ = (s) => document.querySelector(s);
let current = 'orders';
let team = [];
const loadKitchen = kitchenDay($('#kitchen'), R);

const loaders = {
  orders: loadBoard,
  kitchen: loadKitchen,
  menu: loadMenu,
  customers: loadCustomers,
  team: loadTeam,
  settings: loadSettings,
  forecast: loadForecast,
};
const select = tabs((name) => {
  current = name;
  loaders[name]();
});

const formData = (form) => Object.fromEntries(new FormData(form));

// ---------- order board (FR-15, FR-16, FR-19) ----------
async function loadBoard(flashId) {
  try {
    const [{ orders }, people] = await Promise.all([api(`${R}/orders`), api(`${R}/delivery-personnel`)]);
    team = people.deliveryPersonnel.filter((p) => p.status === 'ACTIVE');
    // Cancelled and rejected orders are not cooked, so they are left out of the count and total.
    const live = orders.filter((o) => o.status !== 'CANCELLED' && o.status !== 'REJECTED');
    const total = live.reduce((s, o) => s + o.total, 0);
    $('#board-summary').textContent = `${live.length} order${live.length === 1 ? '' : 's'} for today, ${tnd(total)}`;
    const column = (label, list) => `<div class="column"><h3>${esc(label)} <span class="chip">${list.length}</span></h3>${list.map((o) => ticket(o, flashId)).join('') || '<p class="muted" style="padding:0 .35rem">Nothing here</p>'}</div>`;
    // ADR-0008: one extra column holds every order that ended without delivery.
    $('#board').innerHTML = STATUS_STEPS.map(([status, label]) => column(label, orders.filter((o) => o.status === status))).join('')
      + column('Closed', orders.filter((o) => isClosed(o.status)));
    wireTickets();
  } catch (err) {
    showError(err);
  }
}

function ticketActions(o) {
  const actions = [];
  if (o.allowedNext.includes('IN_PREPARATION')) actions.push(`<button class="small" data-prepare="${esc(o.orderId)}">Start preparing</button>`);
  if (o.allowedNext.includes('ASSIGNED')) {
    actions.push(`<select data-courier-for="${esc(o.orderId)}" aria-label="Delivery person for ${esc(o.orderId)}">${team.map((p) => `<option value="${esc(p.deliveryPersonId)}">${esc(p.fullName)}</option>`).join('')}</select>`);
    actions.push(`<button class="small" data-assign="${esc(o.orderId)}" ${team.length ? '' : 'disabled'}>Assign</button>`);
  }
  // ADR-0008: reject before a delivery person is assigned; the reason opens on demand.
  if (o.allowedNext.includes('REJECTED')) actions.push(`<button class="danger small" data-reject="${esc(o.orderId)}">Reject</button>`);
  return actions;
}

function ticket(o, flashId) {
  const actions = ticketActions(o);
  return `<article class="ticket ${o.orderId === flashId ? 'flash' : ''} ${isClosed(o.status) ? 'closed' : ''}">
    <div class="order-id">${esc(o.orderId)}</div>${o.bagNumber ? `
    <div><span class="chip">${bagLabel(o.bagNumber)}</span></div>` : ''}
    <div><strong>${esc(o.customer.fullName)}</strong>, ${esc(o.customer.organizationName)}${o.customer.organizationZone ? ` · ${esc(o.customer.organizationZone)}` : ''}</div>
    <div class="muted">${esc(o.customer.phoneNumber)}, ordered ${time(o.createdAt)}</div>
    <ul>${o.items.map((i) => `<li>${i.quantity} × ${esc(i.name)}</li>`).join('')}</ul>
    <div><strong>${tnd(o.total)}</strong> ${paymentChip(o.paymentMethod, o.paymentStatus)}</div>
    ${o.delivery ? `<div class="muted">With ${esc(o.delivery.deliveryPersonName)}</div>` : ''}
    ${isClosed(o.status) ? `<div style="margin-top:.4rem">${statusChip(o.status)}</div>${closureNote(o.closure)}` : ''}
    ${actions.length ? `<div class="actions">${actions.join('')}</div>` : ''}
    <div data-reject-box="${esc(o.orderId)}"></div>
  </article>`;
}

function openRejectForm(orderId) {
  const box = document.querySelector(`[data-reject-box="${CSS.escape(orderId)}"]`);
  box.innerHTML = `<form class="reason-form">
      <label>Why reject it? The customer sees this.
        <select name="reasonCode" required>${reasonOptions(REJECT_REASONS)}</select></label>
      <input name="note" maxlength="200" placeholder="Optional note for the customer" aria-label="Optional note for the customer">
      <div class="actions"><button class="danger small" type="submit">Reject order</button><button class="secondary small" type="button" data-reject-cancel>Keep it</button></div>
    </form>`;
  box.querySelector('[data-reject-cancel]').addEventListener('click', () => {
    box.innerHTML = '';
    if (refreshHeld) {
      refreshHeld = false;
      loadBoard();
    }
  });
  box.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const { reasonCode, note } = formData(e.target);
    act(`${R}/orders/${orderId}/reject`, note ? { reasonCode, note } : { reasonCode }, `Order ${orderId} rejected. The customer has been told why.`);
  });
}

function wireTickets() {
  for (const b of document.querySelectorAll('[data-reject]')) b.addEventListener('click', () => openRejectForm(b.dataset.reject));
  for (const b of document.querySelectorAll('[data-prepare]')) {
    b.addEventListener('click', () => act(`${R}/orders/${b.dataset.prepare}/start-preparation`, {}, `Order ${b.dataset.prepare} is being prepared`));
  }
  for (const b of document.querySelectorAll('[data-assign]')) {
    b.addEventListener('click', () => {
      const deliveryPersonId = document.querySelector(`[data-courier-for="${b.dataset.assign}"]`).value;
      act(`${R}/orders/${b.dataset.assign}/assign`, { deliveryPersonId }, `Order ${b.dataset.assign} assigned`);
    });
  }
}

async function act(path, body, message) {
  refreshHeld = false; // loadBoard below refreshes everything anyway
  try {
    await api(path, { method: 'POST', body });
    toast(message);
    loadBoard();
  } catch (err) {
    showError(err);
  }
}

// ---------- menu (FR-07, FR-08) ----------
async function loadMenu() {
  try {
    const { items } = await api(`${R}/menu`);
    $('#menu-table').innerHTML = `<tr><th>Dish</th><th class="num">Price</th><th>Available</th><th></th></tr>` + items.map((i) => `
      <tr>
        <td><strong>${esc(i.name)}</strong><br><span class="muted">${esc(i.description)}</span></td>
        <td class="num"><input type="number" step="0.001" min="0.1" value="${i.price}" data-price="${esc(i.menuItemId)}" aria-label="Price of ${esc(i.name)}" style="width:6.5rem;margin:0 0 0 auto"></td>
        <td><label class="switch"><input type="checkbox" data-avail="${esc(i.menuItemId)}" ${i.available ? 'checked' : ''} aria-label="${esc(i.name)} available"><span></span></label></td>
        <td><button class="danger small" data-remove="${esc(i.menuItemId)}">Remove</button></td>
      </tr>`).join('');
    for (const el of document.querySelectorAll('[data-avail]')) {
      el.addEventListener('change', () => patchItem(el.dataset.avail, { available: el.checked }, el.checked ? 'Back on the menu' : 'Marked unavailable'));
    }
    for (const el of document.querySelectorAll('[data-price]')) {
      el.addEventListener('change', () => patchItem(el.dataset.price, { price: Number(el.value) }, 'Price updated'));
    }
    for (const el of document.querySelectorAll('[data-remove]')) {
      el.addEventListener('click', async () => {
        try {
          await api(`${R}/menu/items/${el.dataset.remove}`, { method: 'DELETE' });
          toast('Dish removed from the menu');
          loadMenu();
        } catch (err) { showError(err); }
      });
    }
  } catch (err) {
    showError(err);
  }
}

async function patchItem(id, body, message) {
  try {
    await api(`${R}/menu/items/${id}`, { method: 'PATCH', body });
    toast(message);
  } catch (err) {
    showError(err);
    loadMenu();
  }
}

$('#add-item').addEventListener('submit', async (e) => {
  e.preventDefault();
  const d = formData(e.target);
  try {
    await api(`${R}/menu/items`, { method: 'POST', body: { name: d.name, description: d.description, price: Number(d.price) } });
    e.target.reset();
    toast(`${d.name} added to the menu`);
    loadMenu();
  } catch (err) { showError(err); }
});

// ---------- customers (FR-01–FR-04, FR-16, FR-17) ----------
async function loadCustomers() {
  try {
    const [{ customers }, { organizations }] = await Promise.all([api(`${R}/customers`), api('/organizations')]);
    $('#org-select').innerHTML = organizations.map((o) => `<option value="${esc(o.organizationId)}">${esc(o.name)}${o.zone ? ` (${esc(o.zone)})` : ''}</option>`).join('');
    $('#customer-table').innerHTML = `<tr><th>Customer</th><th>Organization</th><th>Eligible</th></tr>` + customers.map((c) => `
      <tr>
        <td><strong>${esc(c.fullName)}</strong><br><span class="muted">${esc(c.phoneNumber)}</span></td>
        <td>${esc(c.organizationName)}${c.organizationZone ? `<br><span class="muted">${esc(c.organizationZone)}</span>` : ''}</td>
        <td><label class="switch"><input type="checkbox" data-eligible="${esc(c.customerId)}" ${c.eligible ? 'checked' : ''} aria-label="${esc(c.fullName)} eligible"><span></span></label></td>
      </tr>`).join('');
    for (const el of document.querySelectorAll('[data-eligible]')) {
      el.addEventListener('change', async () => {
        try {
          await api(`${R}/customers/${el.dataset.eligible}`, { method: 'PATCH', body: { eligible: el.checked } });
          toast(el.checked ? 'Customer can order again' : 'Customer can no longer order');
        } catch (err) { showError(err); }
      });
    }
  } catch (err) {
    showError(err);
  }
}

$('#register').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    const { customer } = await api(`${R}/customers`, {
      method: 'POST',
      body: {
        fullName: f.fullName.value,
        phoneNumber: f.phoneNumber.value.replace(/[\s.-]/g, ''),
        organizationId: f.organizationId.value,
        eligible: f.eligible.checked,
        identityVerified: f.identityVerified.checked,
      },
    });
    f.reset();
    toast(`${customer.fullName} registered. They received an SMS to sign in.`);
    loadCustomers();
  } catch (err) { showError(err); }
});

$('#add-org').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/organizations', { method: 'POST', body: formData(e.target) });
    e.target.reset();
    toast('Organization added');
    loadCustomers();
  } catch (err) { showError(err); }
});

// ---------- delivery team (FR-18, FR-30) ----------
async function loadTeam() {
  try {
    const { deliveryPersonnel } = await api(`${R}/delivery-personnel`);
    $('#team-table').innerHTML = `<tr><th>Name</th><th>Username</th><th>Phone</th><th>Status</th></tr>` + deliveryPersonnel.map((p) => `
      <tr><td><strong>${esc(p.fullName)}</strong></td><td>${esc(p.identity)}</td><td>${esc(p.phoneNumber || '')}</td><td><span class="chip ok">${esc(p.status.toLowerCase())}</span></td></tr>`).join('');
  } catch (err) {
    showError(err);
  }
}

$('#add-courier').addEventListener('submit', async (e) => {
  e.preventDefault();
  const d = formData(e.target);
  if (!d.phoneNumber) delete d.phoneNumber;
  else d.phoneNumber = d.phoneNumber.replace(/[\s.-]/g, '');
  try {
    await api(`${R}/delivery-personnel`, { method: 'POST', body: d });
    e.target.reset();
    toast(`Account created for ${d.fullName}`);
    loadTeam();
  } catch (err) { showError(err); }
});

// ---------- settings (FR-12, FR-13, FR-26) ----------
async function loadSettings() {
  try {
    const { settings } = await api(`${R}/settings`);
    const f = $('#settings');
    f.orderingDeadline.value = settings.orderingDeadline;
    f.cashOnDeliveryEnabled.checked = settings.cashOnDeliveryEnabled;
    f.ePaymentEnabled.checked = settings.ePaymentEnabled;
  } catch (err) {
    showError(err);
  }
}

$('#settings').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    await api(`${R}/settings`, {
      method: 'PUT',
      body: { orderingDeadline: f.orderingDeadline.value, cashOnDeliveryEnabled: f.cashOnDeliveryEnabled.checked, ePaymentEnabled: f.ePaymentEnabled.checked },
    });
    toast('Settings saved');
  } catch (err) { showError(err); }
});

// ---------- AI-assisted prep forecast (FR-31, advisory) ----------
async function loadForecast() {
  $('#forecast').innerHTML = '<p class="muted">Calculating the forecast…</p>';
  try {
    const { forecast: f } = await api(`${R}/forecast`);
    const max = Math.max(1, ...f.dishes.map((d) => d.high));
    const conf = { high: 'ok', medium: 'info', low: 'warn' };
    $('#forecast').innerHTML = `
      <h1>Prep forecast for ${esc(f.weekday)} ${esc(f.serviceDate)}</h1>
      ${f.note ? `<p class="muted">${esc(f.note)}</p>` : ''}
      <div class="grid-2">
        <div class="panel">
          <table class="data">
            <tr><th>Dish</th><th class="num">Expected</th><th style="width:40%"></th><th class="num">Ordered so far</th><th>Confidence</th></tr>
            ${f.dishes.map((d) => `<tr>
              <td><strong>${esc(d.name)}</strong>${d.available ? '' : ' <span class="chip bad">Unavailable</span>'}</td>
              <td class="num"><strong>${d.expected}</strong><br><span class="muted">${d.low}–${d.high}</span></td>
              <td><div class="band" aria-hidden="true"><div class="range" style="left:${(d.low / max) * 100}%;width:${((d.high - d.low) / max) * 100}%"></div><div class="bar" style="width:${(d.expected / max) * 100}%;opacity:.85"></div></div></td>
              <td class="num">${d.alreadyOrdered}</td>
              <td><span class="chip ${conf[d.confidence]}">${esc(d.confidence)}</span></td>
            </tr>`).join('')}
            <tr><td><strong>Total</strong></td><td class="num"><strong>${f.totals.expected}</strong><br><span class="muted">${f.totals.low}–${f.totals.high}</span></td><td></td><td class="num">${f.totals.alreadyOrdered}</td><td></td></tr>
          </table>
        </div>
        <div>
          <div class="panel">
            <h3>Advice for the kitchen</h3>
            <div class="advisory">${esc(f.summary)}</div>
            <p class="muted" style="margin-top:.75rem">${esc(f.advisory)} Written by: ${esc(f.summarySource)}.</p>
          </div>
          <div class="panel">
            <h3>How reliable is it?</h3>
            ${f.accuracy ? `<p>Over the last ${f.accuracy.days.length} service days the forecast was off by <strong>${f.accuracy.meanAbsoluteError} dishes a day</strong> on average (${f.accuracy.meanAbsolutePercentError}%).</p>` : '<p>Not enough history yet to measure accuracy.</p>'}
            <p class="muted">${esc(f.method)} Based on ${f.historyDays} days with orders. It never changes orders or the menu.</p>
          </div>
        </div>
      </div>`;
  } catch (err) {
    showError(err);
  }
}

// While staff are typing a reject reason, a live refresh would wipe the form.
// Hold the refresh and run it once the form is closed.
let refreshHeld = false;
const rejectFormOpen = () => Boolean(document.querySelector('[data-reject-box] form'));

function refresh(event) {
  if (current === 'kitchen') loadKitchen();
  if (current !== 'orders') return;
  if (rejectFormOpen()) {
    refreshHeld = true;
    return;
  }
  loadBoard(event.orderId);
}

// "Start all" sends one event per order. Wait a moment so 20 events reload the
// screen once, not 20 times.
let refreshTimer;
onLiveEvents((type, event) => {
  if (type === 'OrderSubmitted') toast(`New order ${event.orderId}`);
  if (type === 'DeliveryLocationUpdated') return; // staff pages show no courier position
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => refresh(event), 150);
});

// A kitchen tablet that slept may have missed live events: count again when it wakes.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && current === 'kitchen') loadKitchen();
});

select('orders');
