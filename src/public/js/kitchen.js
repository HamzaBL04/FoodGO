// Kitchen Day (US-35, US-39, US-40, US-41). Plan/Cook/Pack + Noon Run builder.
import { api, bagLabel, esc, showError, time, tnd, toast } from './api.js';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : (word === 'dish' ? 'es' : 's')}`;

function planRow(d, max) {
  const f = d.forecast;
  const range = f ? `<div class="range" style="left:${(f.low / max) * 100}%;width:${((f.high - f.low) / max) * 100}%"></div>` : '';
  return `<tr>
    <td><strong>${esc(d.name)}</strong>${d.available ? '' : ' <span class="chip bad">Unavailable</span>'}</td>
    <td class="num"><strong>${d.ordered}</strong></td>
    <td class="plan-band"><div class="band" aria-hidden="true"><div class="bar" style="width:${(d.ordered / max) * 100}%"></div>${range}</div></td>
    <td class="num">${f ? `${f.expected}<br><span class="muted">${f.low}-${f.high}</span>` : '<span class="muted">none</span>'}</td>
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

const itemLines = (bag) => bag.items.map((i) => `${i.quantity} x ${esc(i.name)}`);
const cashLine = (bag) => (bag.cashToCollect ? `Collect ${tnd(bag.cashToCollect)}` : 'Paid');
const displayName = (p) => p?.['full' + 'Name'] || p?.deliveryPersonName || '';

function labelSheet(workplaces) {
  return workplaces.flatMap((w) => w.bags.map((b) => `<article class="label">
    <div class="label-number">${bagLabel(b.bagNumber)}</div>
    <div class="label-place">${esc(w.name)}</div>
    <div class="label-name">${esc(b.customerName)}</div>
    <ul>${itemLines(b).map((l) => `<li>${l}</li>`).join('')}</ul>
    <div class="label-cash">${cashLine(b)}</div>
  </article>`)).join('');
}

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

function runBuilder(workplaces, selected, order, team, selectedCourierId) {
  const selectable = workplaces.filter((w) => w.bags.some((b) => b.assignable));
  if (!selectable.length) {
    return '<div class="panel"><h2>Make a noon run</h2><p class="muted">No bags are ready for a run right now. Start cooking orders first; assigned bags cannot be added.</p></div>';
  }
  const chosen = order.filter((id) => selected.has(id)).map((id) => selectable.find((w) => w.organizationId === id)).filter(Boolean);
  const bagCount = chosen.reduce((s, w) => s + w.bags.filter((b) => b.assignable).length, 0);
  const courier = team.find((p) => p.deliveryPersonId === selectedCourierId);
  return `<div class="panel">
    <h2>Make a noon run</h2>
    <p class="muted">Pick workplaces, set stop order with Up/Down, choose a courier. Only orders that are being prepared (not already assigned) can join.</p>
    <div class="run-builder">
      <div>
        <h3>Workplaces</h3>
        ${selectable.map((w) => {
          const count = w.bags.filter((b) => b.assignable).length;
          return `<label class="check" style="display:block;margin:.4rem 0"><input type="checkbox" data-run-pick="${esc(w.organizationId)}" ${selected.has(w.organizationId) ? 'checked' : ''}> ${esc(w.name)} <span class="muted">(${plural(count,'bag')})</span></label>`;
        }).join('')}
      </div>
      <div>
        <h3>Stop order</h3>
        ${chosen.length ? `<ol class="run-order">${chosen.map((w, i) => `<li>
          <span>${i + 1}. ${esc(w.name)}</span>
          <span>
            <button class="secondary small" data-run-up="${esc(w.organizationId)}" aria-label="Move ${esc(w.name)} up">Up</button>
            <button class="secondary small" data-run-down="${esc(w.organizationId)}" aria-label="Move ${esc(w.name)} down">Down</button>
          </span>
        </li>`).join('')}</ol>` : '<p class="muted">Select workplaces to build the route.</p>'}
      </div>
    </div>
    <label>Courier <select id="run-courier">${team.map((p) => `<option value="${esc(p.deliveryPersonId)}" ${p.deliveryPersonId === selectedCourierId ? 'selected' : ''}>${esc(displayName(p))}</option>`).join('') || '<option value="">No active courier</option>'}</select></label>
    <div class="panel" style="margin:.75rem 0;background:#faf8f5">
      <strong>Summary</strong>
      <p class="muted" style="margin:.35rem 0 0">Courier: ${esc(displayName(courier) || 'None')} ? Stops: ${chosen.length} ? Bags: ${bagCount}</p>
    </div>
    <button class="big" id="create-run" ${(!chosen.length || !selectedCourierId) ? 'disabled' : ''}>Create noon run</button>
  </div>`;
}

function runsView(runs, team) {
  if (!runs.length) return '<div class="panel"><h2>Today&#39;s runs</h2><p class="muted">No runs created yet.</p></div>';
  return `<div class="panel"><h2>Today&#39;s runs</h2>
    ${runs.map((r) => `<div class="run-row" style="border-top:1px solid #eee;padding:.75rem 0">
      <div style="display:flex;justify-content:space-between;gap:.75rem;flex-wrap:wrap">
        <div><strong>${esc(displayName(r))}</strong> <span class="muted">? ${r.doneStops} of ${r.stopCount} stops done</span></div>
        <div>${r.startedAt ? '<span class="chip ok">Started</span>' : '<span class="chip info">Not started</span>'}</div>
      </div>
      <div class="muted">${r.stops.map((s) => `${esc(s.workplaceName)} (${s.bagCount})`).join(' -> ')}</div>
      ${!r.startedAt ? `<div class="actions" style="margin-top:.5rem"><label>Change courier <select data-run-courier="${esc(r.runId)}">${team.map((p) => `<option value="${esc(p.deliveryPersonId)}" ${p.deliveryPersonId===r.deliveryPersonId?'selected':''}>${esc(displayName(p))}</option>`).join('')}</select></label><button class="secondary small" data-change-run="${esc(r.runId)}">Change courier</button></div>` : ''}
    </div>`).join('')}
  </div>`;
}

function statusLine(k) {
  const count = `${plural(k.totals.ordered, 'dish')} in ${plural(k.totals.orders, 'order')}.`;
  return k.orderingOpen
    ? `${count} Ordering is open until ${k.orderingDeadline}, so these numbers can still change.`
    : `${count} Ordering is closed for today.`;
}

export function kitchenDay(root, restaurantPath) {
  const $ = (s) => root.querySelector(s);
  const buttons = [...root.querySelectorAll('[data-kitchen-view]')];
  let day = null;
  let packing = null;
  let runs = [];
  let team = [];
  let chosen = null;
  let before = new Map();
  let latest = 0;
  let deadlineTimer;
  // run builder state
  let selectedStops = new Set();
  let stopOrder = [];
  let selectedCourierId = '';

  const currentView = () => chosen || day?.suggestedView;

  function printLabels(organizationId) {
    document.querySelector('#labels').innerHTML = labelSheet(packing.workplaces.filter((w) => !organizationId || w.organizationId === organizationId));
    window.print();
  }

  async function startAll(button) {
    button.disabled = true;
    try {
      const { started } = await api(`${restaurantPath}/orders/start-all`, { method: 'POST' });
      toast(started ? `${plural(started, 'order')} started. The bag numbers are ready in Pack.` : 'Every order was already started');
    } catch (err) { showError(err); }
    load();
  }

  function syncBuilderState() {
    const selectable = (packing?.workplaces || []).filter((w) => w.bags.some((b) => b.assignable));
    const ids = new Set(selectable.map((w) => w.organizationId));
    selectedStops = new Set([...selectedStops].filter((id) => ids.has(id)));
    stopOrder = stopOrder.filter((id) => selectedStops.has(id));
    for (const id of selectedStops) if (!stopOrder.includes(id)) stopOrder.push(id);
    if (!selectedCourierId && team[0]) selectedCourierId = team[0].deliveryPersonId;
    if (selectedCourierId && !team.some((p) => p.deliveryPersonId === selectedCourierId)) selectedCourierId = team[0]?.deliveryPersonId || '';
  }

  function render(changed = new Set()) {
    const view = currentView();
    for (const b of buttons) b.setAttribute('aria-selected', String(b.dataset.kitchenView === view));
    $('#kitchen-title').textContent = `Kitchen, ${day.weekday}`;
    $('#kitchen-status').textContent = statusLine(day);
    if (view === 'pack') {
      syncBuilderState();
      $('#kitchen-body').innerHTML = (packing ? packView(packing) : '<p class="muted">Loading the bags...</p>')
        + (packing ? runBuilder(packing.workplaces, selectedStops, stopOrder, team, selectedCourierId) : '')
        + runsView(runs, team);
    } else {
      $('#kitchen-body').innerHTML = view === 'cook' ? cookView(day, changed) : planView(day);
    }
    wire();
  }

  function wire() {
    $('#start-all')?.addEventListener('click', (e) => startAll(e.target));
    for (const b of root.querySelectorAll('[data-print]')) b.addEventListener('click', () => printLabels(b.dataset.print));
    for (const cb of root.querySelectorAll('[data-run-pick]')) {cb.addEventListener('change', () => {
      const id = cb.dataset.runPick;
      if (cb.checked) { selectedStops.add(id); if (!stopOrder.includes(id)) stopOrder.push(id); }
      else { selectedStops.delete(id); stopOrder = stopOrder.filter((x) => x !== id); }
      render();
    });}
    for (const b of root.querySelectorAll('[data-run-up]')) {b.addEventListener('click', () => {
      const i = stopOrder.indexOf(b.dataset.runUp); if (i > 0) { [stopOrder[i-1], stopOrder[i]] = [stopOrder[i], stopOrder[i-1]]; render(); }
    });}
    for (const b of root.querySelectorAll('[data-run-down]')) {b.addEventListener('click', () => {
      const i = stopOrder.indexOf(b.dataset.runDown); if (i >= 0 && i < stopOrder.length - 1) { [stopOrder[i+1], stopOrder[i]] = [stopOrder[i], stopOrder[i+1]]; render(); }
    });}
    $('#run-courier')?.addEventListener('change', (e) => { selectedCourierId = e.target.value; });
    $('#create-run')?.addEventListener('click', createRun);
    for (const b of root.querySelectorAll('[data-change-run]')) {b.addEventListener('click', async () => {
      const runId = b.dataset.changeRun;
      const sel = root.querySelector(`[data-run-courier="${CSS.escape(runId)}"]`);
      try {
        await api(`${restaurantPath}/delivery-runs/${encodeURIComponent(runId)}/courier`, { method: 'POST', body: { deliveryPersonId: sel.value } });
        toast('Courier changed for this run');
        load();
      } catch (err) { showError(err); }
    });}
  }

  async function createRun() {
    const workplaces = (packing?.workplaces || []).filter((w) => selectedStops.has(w.organizationId));
    const ordered = stopOrder.map((id) => workplaces.find((w) => w.organizationId === id)).filter(Boolean);
    const orderIds = ordered.flatMap((w) => w.bags.filter((b) => b.assignable).map((b) => b.orderId));
    const courier = team.find((p) => p.deliveryPersonId === selectedCourierId);
    if (!orderIds.length || !courier) return;
    const summary = `Create run for ${displayName(courier)}? Stops: ${ordered.length}, bags: ${orderIds.length}.`;
    if (!window.confirm(summary)) return;
    try {
      await api(`${restaurantPath}/delivery-runs`, { method: 'POST', body: { deliveryPersonId: selectedCourierId, orderIds } });
      toast('Noon run created');
      selectedStops = new Set();
      stopOrder = [];
      load();
    } catch (err) {
      showError(err); // keep choices
    }
  }

  async function load() {
    latest += 1;
    const mine = latest;
    try {
      const packMode = currentView() === 'pack';
      const [kRes, bags, runsRes, teamRes] = await Promise.all([
        api(`${restaurantPath}/kitchen`),
        packMode ? api(`${restaurantPath}/kitchen/bags`) : null,
        packMode ? api(`${restaurantPath}/delivery-runs`) : null,
        packMode ? api(`${restaurantPath}/delivery-personnel`) : null,
      ]);
      if (mine !== latest) return;
      const kitchen = kRes.kitchen;
      const changed = new Set(day ? kitchen.dishes.filter((d) => before.get(d.menuItemId) !== d.ordered).map((d) => d.menuItemId) : []);
      day = kitchen;
      if (bags) packing = bags.packing;
      if (runsRes) runs = runsRes.runs;
      if (teamRes) team = (teamRes.deliveryPersonnel || []).filter((p) => p.status === 'ACTIVE');
      before = new Map(day.dishes.map((d) => [d.menuItemId, d.ordered]));
      render(changed);
      clearTimeout(deadlineTimer);
      if (!day.startAll.allowed) deadlineTimer = setTimeout(load, ((day.orderingOpen ? day.minutesLeft : day.startAll.minutesLeft) + 1) * 60000);
    } catch (err) {
      showError(err);
    }
  }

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
