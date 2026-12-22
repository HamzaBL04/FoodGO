// Kitchen Day (US-35, US-39, US-40). "Plan" compares the orders so far with
// the forecast, "Cook" shows one large number per dish and starts the orders,
// "Pack" lists the numbered bags by workplace and prints their labels.
import { api, bagLabel, esc, showError, time, tnd, toast } from './api.js';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : (word === 'dish' ? 'es' : 's')}`;

function planRow(d, max) {
  const f = d.forecast;
  const range = f ? `<div class="range" style="left:${(f.low / max) * 100}%;width:${((f.high - f.low) / max) * 100}%"></div>` : '';
  return `<tr>
    <td><strong>${esc(d.name)}</strong>${d.available ? '' : ' <span class="chip bad">Unavailable</span>'}</td>
    <td class="num"><strong>${d.ordered}</strong></td>
    <td class="plan-band"><div class="band" aria-hidden="true"><div class="bar" style="width:${(d.ordered / max) * 100}%"></div>${range}</div></td>
    <td class="num">${f ? `${f.expected}<br><span class="muted">${f.low}–${f.high}</span>` : '<span class="muted">none</span>'}</td>
  </tr>`;
}

function planView(k) {
  const max = Math.max(1, ...k.dishes.flatMap((d) => [d.ordered, d.forecast ? d.forecast.high : 0]));
  const byForecast = [...k.dishes].sort((a, b) => (b.forecast?.expected ?? 0) - (a.forecast?.expected ?? 0) || b.ordered - a.ordered);
  return `<div class="panel">
    ${k.forecastNote ? `<p class="muted">${esc(k.forecastNote)}</p>` : ''}
    <table class="data">
      <tr><th>Dish</th><th class="num">Ordered</th><th class="plan-band"></th><th class="num">Forecast</th></tr>
      ${byForecast.map((d) => planRow(d, max)).join('')}
      <tr><td><strong>Total</strong></td><td class="num"><strong>${k.totals.ordered}</strong></td><td class="plan-band"></td><td class="num">${k.totals.expected ?? '<span class="muted">none</span>'}</td></tr>
    </table>
    <p class="muted" style="margin:1rem 0 0"><span class="plan-band">Orange is what has been ordered so far, the grey mark is the forecast range.</span> The forecast is advice: you decide what to prepare.</p>
  </div>`;
}

/** ADR-0010: one press starts every waiting order, only after the deadline. */
function startAllBar({ waiting, allowed, from }) {
  if (!waiting) return '';
  if (allowed) return `<button class="big" id="start-all">Start cooking ${waiting === 1 ? 'the 1 waiting order' : `all ${waiting} waiting orders`}</button>`;
  return `<p class="muted">You can start all orders at once from ${time(from)}. Until then customers can still cancel.</p>`;
}

function cookView(k, changed) {
  const cooking = k.dishes.filter((d) => d.ordered > 0);
  if (!cooking.length) {
    return `<div class="empty"><h2>Nothing to cook ${k.orderingOpen ? 'yet' : 'today'}</h2><p>${k.orderingOpen ? 'Dishes appear here as orders come in.' : 'There are no orders for today.'}</p></div>`;
  }
  return `${startAllBar(k.startAll)}<ul class="cook">${cooking.map((d) => `<li class="${changed.has(d.menuItemId) ? 'flash' : ''}">
    <span class="cook-count">${d.ordered}</span><span class="cook-name">${esc(d.name)}</span></li>`).join('')}</ul>`;
}

const itemLines = (bag) => bag.items.map((i) => `${i.quantity} × ${esc(i.name)}`);
const cashLine = (bag) => (bag.cashToCollect ? `Collect ${tnd(bag.cashToCollect)}` : 'Paid');

function packView({ workplaces, waiting }) {
  const note = waiting ? `<p class="muted">${plural(waiting, 'order')} not started yet. A bag gets its number when cooking starts.</p>` : '';
  if (!workplaces.length) return `${note}<div class="empty"><h2>No bags to pack</h2><p>Bags appear here once you start their orders.</p></div>`;
  const count = workplaces.reduce((s, w) => s + w.bags.length, 0);
  return `${note}<button class="big" data-print="">Print ${plural(count, 'label')}</button>
    ${workplaces.map((w) => `<section class="panel pack">
      <header><div><h2>${esc(w.name)}</h2><p class="muted">${plural(w.bags.length, 'bag')}</p></div>
        <button class="secondary small" data-print="${esc(w.organizationId)}" aria-label="Print labels for ${esc(w.name)}">Print these</button></header>
      <ul class="bags">${w.bags.map((b) => `<li>
        <strong class="bag-number">${bagLabel(b.bagNumber)}</strong>
        <span><strong>${esc(b.customerName)}</strong><br>${itemLines(b).join(', ')}</span>
        <span class="chip ${b.cashToCollect ? 'warn' : 'ok'}">${cashLine(b)}</span></li>`).join('')}</ul>
    </section>`).join('')}`;
}

/** What a label may show was decided in ADR-0010: no phone number, no full name. */
function labelSheet(workplaces) {
  return workplaces.flatMap((w) => w.bags.map((b) => `<article class="label">
    <div class="label-number">${bagLabel(b.bagNumber)}</div>
    <div class="label-place">${esc(w.name)}</div>
    <div class="label-name">${esc(b.customerName)}</div>
    <ul>${itemLines(b).map((l) => `<li>${l}</li>`).join('')}</ul>
    <div class="label-cash">${cashLine(b)}</div>
  </article>`)).join('');
}

function statusLine(k) {
  const count = `${plural(k.totals.ordered, 'dish')} in ${plural(k.totals.orders, 'order')}.`;
  return k.orderingOpen
    ? `${count} Ordering is open until ${k.orderingDeadline}, so these numbers can still change.`
    : `${count} Ordering is closed for today.`;
}

/** Wires the Kitchen Day tab. Returns the function that (re)loads it. */
export function kitchenDay(root, restaurantPath) {
  const $ = (s) => root.querySelector(s);
  const buttons = [...root.querySelectorAll('[data-kitchen-view]')];
  let day = null;
  let packing = null; // loaded only while the Pack view is open
  let chosen = null; // null = follow the clock: Plan before the deadline, Cook after
  let before = new Map();
  let latest = 0;
  let deadlineTimer;

  const currentView = () => chosen || day?.suggestedView;

  function printLabels(organizationId) {
    document.querySelector('#labels').innerHTML = labelSheet(packing.workplaces.filter((w) => !organizationId || w.organizationId === organizationId));
    window.print();
  }

  async function startAll(button) {
    button.disabled = true; // a double tap must not send it twice
    try {
      const { started } = await api(`${restaurantPath}/orders/start-all`, { method: 'POST' });
      toast(started ? `${plural(started, 'order')} started. The bag numbers are ready in Pack.` : 'Every order was already started');
    } catch (err) {
      showError(err);
    }
    load();
  }

  function render(changed = new Set()) {
    const view = currentView();
    for (const b of buttons) b.setAttribute('aria-selected', String(b.dataset.kitchenView === view));
    $('#kitchen-title').textContent = `Kitchen, ${day.weekday}`;
    $('#kitchen-status').textContent = statusLine(day);
    if (view === 'pack') $('#kitchen-body').innerHTML = packing ? packView(packing) : '<p class="muted">Loading the bags…</p>';
    else $('#kitchen-body').innerHTML = view === 'cook' ? cookView(day, changed) : planView(day);
    $('#start-all')?.addEventListener('click', (e) => startAll(e.target));
    for (const b of root.querySelectorAll('[data-print]')) b.addEventListener('click', () => printLabels(b.dataset.print));
  }

  async function load() {
    latest += 1;
    const mine = latest;
    try {
      const [{ kitchen }, bags] = await Promise.all([
        api(`${restaurantPath}/kitchen`),
        currentView() === 'pack' ? api(`${restaurantPath}/kitchen/bags`) : null,
      ]);
      // Two orders close together start two loads. A slow older answer must not
      // replace a newer one, or the kitchen would cook from an old number.
      if (mine !== latest) return;
      const changed = new Set(day ? kitchen.dishes.filter((d) => before.get(d.menuItemId) !== d.ordered).map((d) => d.menuItemId) : []);
      day = kitchen;
      if (bags) packing = bags.packing;
      before = new Map(day.dishes.map((d) => [d.menuItemId, d.ordered]));
      render(changed);
      clearTimeout(deadlineTimer);
      // No order arrives to refresh the page when the deadline passes, so ask again then.
      if (!day.startAll.allowed) deadlineTimer = setTimeout(load, ((day.orderingOpen ? day.minutesLeft : day.startAll.minutesLeft) + 1) * 60000);
    } catch (err) {
      showError(err);
    }
  }

  // Empty the sheet again, or printing any other page later would print old labels.
  window.addEventListener('afterprint', () => { document.querySelector('#labels').innerHTML = ''; });

  for (const b of buttons) {
    b.addEventListener('click', () => {
      chosen = b.dataset.kitchenView;
      if (day) render();
      if (chosen === 'pack') load();
    });
  }
  return load;
}
