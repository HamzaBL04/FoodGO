import { api, bagLabel, esc, tnd, time, toast, showError, requireSession, mountTopbar, onLiveEvents, statusChip, closureNote, reasonOptions, FAILED_DELIVERY_REASONS } from './api.js';
import { createDeliveryMap, etaBadge } from './map.js';

const session = await requireSession('DELIVERY');
mountTopbar(session);
const $ = (s) => document.querySelector(s);
let openId = null;
let watchId = null;
let activeMap = null;
let shareErrorShown = false;
let activeRunId = null; // when sharing location for a Noon Run
let currentRun = null;
let activeRunMap = null;

// ---------- location sharing (ADR-0009 / ADR-0011) ----------
function stopSharing() {
  if (watchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  activeRunId = null;
  shareErrorShown = false;
}

async function postLocation({ assignmentId = null, runId = null }, position) {
  try {
    const path = runId
      ? `/delivery/runs/${encodeURIComponent(runId)}/location`
      : `/delivery/assignments/${encodeURIComponent(assignmentId)}/location`;
    await api(path, {
      method: 'POST',
      body: {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracyMeters: position.coords.accuracy,
      },
    });
    const status = $('#share-status');
    if (status) status.textContent = 'Sharing your live location with the customer';
  } catch (err) {
    if (!shareErrorShown) {
      showError(err);
      shareErrorShown = true;
    }
  }
}

function startSharing({ assignmentId = null, runId = null }) {
  if (!navigator.geolocation) {
    toast('This browser cannot share your location.', 'error');
    return;
  }
  activeRunId = runId;
  watchId = navigator.geolocation.watchPosition(
    (position) => postLocation({ assignmentId, runId: activeRunId || runId }, position),
    () => {
      if (!shareErrorShown) {
        toast('Location permission denied. Enable it to show your position on the customer map.', 'error');
        shareErrorShown = true;
      }
      stopSharing();
      const button = $('#share-location');
      if (button) button.hidden = false;
      const status = $('#share-status');
      if (status) status.textContent = '';
    },
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 },
  );
  const button = $('#share-location');
  if (button) button.hidden = true;
  const status = $('#share-status');
  if (status) status.textContent = 'Starting live location...';
}

function locationControlSingle(a) {
  if (a.status !== 'STARTED') return '';
  const sharing = watchId !== null && !activeRunId;
  return `<div class="location-share">
      <button class="secondary small" id="share-location" ${sharing ? 'hidden' : ''}>Share my live location</button>
      <span class="location-status" id="share-status">${sharing ? 'Sharing your live location with the customer' : ''}</span>
      <span class="muted">Optional. Only while you are on the way, and only for your assigned customer.</span>
    </div>`;
}

function locationControlRun(run) {
  if (!run.startedAt || run.finished) return '';
  const sharing = watchId !== null && activeRunId === run.runId;
  return `<div class="location-share">
      <button class="secondary small" id="share-location-run" ${sharing ? 'hidden' : ''}>Share my live location</button>
      <span class="location-status" id="share-status">${sharing ? 'Sharing your live location for this run' : ''}</span>
      <span class="muted">Optional. Shared for the current stop only.</span>
    </div>`;
}

// ---------- Noon Run (ADR-0011) ----------
function runBagCard(bag) {
  const cash = bag.cashToCollect > 0 ? `<span class="muted">Collect ${tnd(bag.cashToCollect)} cash</span>` : '<span class="muted">Already paid</span>';
  return `<li class="run-bag">
    <div style="display:flex;justify-content:space-between;gap:.5rem;align-items:start">
      <div><strong>${bag.bagNumber ? bagLabel(bag.bagNumber) : ''} ${esc(bag.orderId)}</strong><br><span>${esc(bag.customerName)}</span><br>${cash}</div>
      ${statusChip(bag.orderStatus)}
    </div>
    <div class="actions" style="margin-top:.5rem">
      <button class="small secondary" data-open-bag="${esc(bag.assignmentId)}">Open details</button>
    </div>
  </li>`;
}

function runStopBlock(stop, currentStop) {
  const done = stop.done;
  const isCurrent = currentStop === stop.number;
  const state = done ? 'Done' : (isCurrent ? 'Current stop' : 'Upcoming stop');
  return `<section class="panel run-stop ${done ? 'done' : ''} ${isCurrent ? 'current' : ''}">
    <header style="display:flex;justify-content:space-between;gap:.75rem;align-items:baseline">
      <div><h3 style="margin:0">Stop ${stop.number}: ${esc(stop.workplace.name)}</h3><p class="muted" style="margin:.2rem 0 0">${esc(stop.workplace.zone || '')}</p></div>
      <span class="chip ${done ? 'ok' : (isCurrent ? 'info' : '')}">${state}</span>
    </header>
    <ul class="run-bags">${stop.bags.map(runBagCard).join('')}</ul>
  </section>`;
}

function renderRun(run) {
  if (!run) return '';
  const started = Boolean(run.startedAt);
  const progress = `${run.doneStops || 0} of ${run.stopCount || run.stops.length} stops done`;
  return `<section class="panel" id="run-panel">
    <div style="display:flex;justify-content:space-between;gap:1rem;align-items:start;flex-wrap:wrap">
      <div>
        <h2 style="margin:0">Noon run</h2>
        <p class="muted" style="margin:.25rem 0 0">${esc(progress)}. Total cash to collect: <strong>${tnd(run.totalCashToCollect || 0)}</strong></p>
      </div>
      ${!started ? '<button class="big" id="start-run">Start run</button>' : ''}
      ${run.finished ? '<span class="chip ok">Run finished</span>' : ''}
    </div>
    ${locationControlRun(run)}
    ${run.startedAt && !run.finished ? `<div class="tracking-panel" style="margin:.75rem 0"><div class="tracking-head"><strong>Run map</strong><span id="run-eta" class="muted"></span></div><div class="delivery-map" id="run-map"></div><small class="muted" style="padding:.35rem .75rem;display:block">Route shows the way to the current stop.</small></div>` : ''}
    <div class="run-stops">${run.stops.map((s) => runStopBlock(s, run.currentStop)).join('')}</div>
  </section>`;
}

async function loadCurrentRun() {
  const { run } = await api('/delivery/runs/current');
  currentRun = run;
  return run;
}

// ---------- single deliveries list (FR-20, BR-08) ----------
async function mountRunMap(run) {
  if (activeRunMap) { activeRunMap.destroy(); activeRunMap = null; }
  const el = $('#run-map');
  if (!el || !run || !run.startedAt || run.finished) return;
  try {
    const { tracking } = await api(`/delivery/runs/${encodeURIComponent(run.runId)}/tracking`);
    const eta = $('#run-eta');
    if (eta) eta.textContent = tracking.etaMinutes ? `ETA to current stop: ~${tracking.etaMinutes} min` : (tracking.live ? 'Live' : '');
    activeRunMap = createDeliveryMap(el, tracking);
  } catch {
    el.innerHTML = '<div class="map-fallback"><strong>Map unavailable</strong><p>The run still works without the map.</p></div>';
  }
}

async function loadJobs() {
  try {
    const [{ assignments }, run] = await Promise.all([api('/delivery/assignments'), loadCurrentRun()]);
    if (activeRunId && (!run || run.finished)) stopSharing();
    const singles = assignments.filter((a) => !a.runId);
    const finished = (a) => a.status === 'COMPLETED' || a.status === 'FAILED';
    const active = singles.filter((a) => !finished(a));
    const done = singles.filter(finished).slice(0, 5);
    const card = (a) => `<button class="job ${finished(a) ? 'done' : ''}" data-id="${esc(a.assignmentId)}">
        <div style="display:flex;justify-content:space-between;gap:1rem"><span class="order-id">${a.bagNumber ? `${bagLabel(a.bagNumber)} - ` : ''}${esc(a.orderId)}</span>${statusChip(a.orderStatus)}</div>
        <div><strong>${esc(a.customerName)}</strong>, ${esc(a.destination)}${a.destinationZone ? ` - ${esc(a.destinationZone)}` : ''}</div>
        <div class="muted">${a.status === 'FAILED' ? 'Could not deliver' : a.paymentMethod === 'CASH_ON_DELIVERY' && a.paymentStatus !== 'PAID' ? `Collect ${tnd(a.total)} in cash` : 'Already paid'}</div>
      </button>`;
    $('#run-root').innerHTML = renderRun(run);
    wireRun();
    mountRunMap(run);
    $('#jobs').innerHTML = (active.length ? active.map(card).join('') : '<div class="empty"><h2>No single deliveries right now</h2><p>New assignments appear here automatically.</p></div>')
      + (done.length ? `<h3 style="margin-top:2rem">Finished recently</h3>${done.map(card).join('')}` : '');
    for (const b of document.querySelectorAll('.job')) b.addEventListener('click', () => openJob(b.dataset.id));
  } catch (err) {
    showError(err);
  }
}

function wireRun() {
  $('#start-run')?.addEventListener('click', async () => {
    try {
      await api(`/delivery/runs/${encodeURIComponent(currentRun.runId)}/start`, { method: 'POST' });
      toast('Run started. Customers on the current stop can now follow delivery.');
      await loadJobs();
    } catch (err) { showError(err); }
  });
  $('#share-location-run')?.addEventListener('click', () => {
    if (currentRun) startSharing({ runId: currentRun.runId });
  });
  for (const b of document.querySelectorAll('[data-open-bag]')) b.addEventListener('click', () => openJob(b.dataset.openBag));
}

// ---------- one delivery (FR-21, FR-22, FR-23) ----------
function actionFor(a, cash) {
  if (a.status === 'ASSIGNED') {
    if (a.runId) return '<p class="muted">Start this delivery from the Noon Run (use ?Start run?).</p>';
    return `<button class="big" id="start">I picked it up, start delivery</button>`;
  }
  if (a.status === 'COMPLETED') return `<p class="chip ok">Delivered at ${time(a.completedAt)}</p>`;
  if (a.status === 'FAILED') return `<p class="chip bad">Marked as not delivered at ${time(a.completedAt)}</p>${closureNote(a.order.closure)}`;
  const cashBox = cash ? `<label class="check collect"><input type="checkbox" id="cash" checked> I collected ${tnd(a.payment.amountToCollect)} in cash</label>` : '';
  return `${cashBox}<button class="big" id="confirm">Confirm delivered</button>
    <button class="danger" id="fail-open" style="margin-top:.75rem;width:100%">I couldn't deliver it</button>
    <form class="reason-form panel" id="fail-form" hidden>
      <label>What happened?<select name="reasonCode" required>${reasonOptions(FAILED_DELIVERY_REASONS)}</select></label>
      <input name="note" maxlength="200" placeholder="Optional note for the restaurant" aria-label="Optional note for the restaurant">
      <button class="danger" type="submit">Mark as not delivered</button>
    </form>`;
}

async function mountTracking(assignmentId) {
  if (activeMap) {
    activeMap.destroy();
    activeMap = null;
  }
  try {
    const { tracking } = await api(`/delivery/assignments/${encodeURIComponent(assignmentId)}/tracking`);
    $('#tracking-eta').innerHTML = etaBadge(tracking);
    activeMap = createDeliveryMap($('#tracking-map'), tracking);
  } catch {
    $('#tracking-map').innerHTML = '<div class="map-fallback"><strong>Map unavailable</strong></div>';
  }
}

function wireJobActions(id, a) {
  $('#start')?.addEventListener('click', () => step(`/delivery/assignments/${id}/start`, {}, 'Delivery started. The customer can see you are on the way.', { single: true }));
  $('#confirm')?.addEventListener('click', () => step(`/delivery/assignments/${id}/confirm`, { cashCollected: $('#cash') ? $('#cash').checked : undefined }, 'Delivery confirmed', { single: !a.runId }));
  $('#fail-open')?.addEventListener('click', () => {
    $('#fail-form').hidden = false;
    $('#fail-open').hidden = true;
  });
  $('#fail-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const { reasonCode, note } = Object.fromEntries(new FormData(e.target));
    step(`/delivery/assignments/${id}/fail`, note ? { reasonCode, note } : { reasonCode }, 'Recorded as not delivered. The restaurant and the admin can see it.', { single: !a.runId });
  });
  $('#share-location')?.addEventListener('click', () => startSharing({ assignmentId: id }));
}

async function openJob(id) {
  try {
    const { assignment: a } = await api(`/delivery/assignments/${encodeURIComponent(id)}`);
    if (activeMap) {
      activeMap.destroy();
      activeMap = null;
    }
    openId = id;
    const cash = a.payment.amountToCollect > 0;
    const action = actionFor(a, cash);
    const inRun = Boolean(a.runId);
    $('#detail').innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:baseline"><h1 class="order-id" style="font-size:2rem">${esc(a.order.orderId)}</h1>${statusChip(a.order.status)}</div>
      ${inRun ? '<p class="muted">Part of a Noon Run. Start/track the run from the main deliveries screen.</p>' : ''}
      ${cash && (a.status === 'ASSIGNED' || a.status === 'STARTED') ? `<div class="collect">Collect ${tnd(a.payment.amountToCollect)} in cash</div>` : ''}
      <dl class="facts panel">
        <dt>Pick up at</dt><dd>${esc(a.pickup.restaurantName)}</dd><span class="muted">${esc([a.pickup.address, a.pickup.zone].filter(Boolean).join(' - '))}</span>
        <dt>Deliver to</dt><dd>${esc(a.customer.fullName)}</dd><span class="muted">${esc([a.customer.destination, a.customer.destinationZone].filter(Boolean).join(' - '))}</span>
        <dt>Phone</dt><dd><a href="tel:${esc(a.customer.phoneNumber)}">${esc(a.customer.phoneNumber)}</a></dd>
        ${a.order.bagNumber ? `<dt>Label on the bag</dt><dd>${bagLabel(a.order.bagNumber)}</dd>` : ''}
        <dt>In the bag</dt><dd style="font-size:1rem">${a.order.items.map((i) => `${i.quantity} x ${esc(i.name)}`).join('<br>')}</dd>
      </dl>
      <div class="tracking-panel">
        <div class="tracking-head"><strong>Delivery map</strong><span id="tracking-eta"></span></div>
        <div class="delivery-map" id="tracking-map"></div>
      </div>
      ${inRun ? '' : locationControlSingle(a)}
      <div style="margin-top:1rem">${action}</div>`;
    $('#list-view').hidden = true;
    $('#detail-view').hidden = false;
    wireJobActions(id, a);
    mountTracking(id);
  } catch (err) {
    showError(err);
  }
}

async function step(path, body, message, { single = false } = {}) {
  try {
    await api(path, { method: 'POST', body });
    if (single) stopSharing();
    // For run bags keep location sharing active.
    toast(message);
    if (currentRun && !single) {
      // refresh run view; if bag is part of run, go back to list so courier sees next action
      await loadJobs();
      $('#detail-view').hidden = true;
      $('#list-view').hidden = false;
      openId = null;
    } else {
      openJob(openId);
    }
  } catch (err) {
    showError(err);
  }
}

$('#back').addEventListener('click', async () => {
  if (activeMap) {
    activeMap.destroy();
    activeMap = null;
  }
  // Keep run sharing active when going back.
  if (!activeRunId) stopSharing();
  openId = null;
  $('#detail-view').hidden = true;
  $('#list-view').hidden = false;
  await loadJobs();
});

onLiveEvents((type, event) => {
  if (type === 'DeliveryAssigned') toast(`New delivery: order ${event.orderId}`);
  if (type === 'DeliveryStatusChanged' && (event.status === 'DELIVERED' || event.status === 'DELIVERY_FAILED')) {
    // stop only single-delivery sharing; run sharing continues until run finished
    if (!activeRunId) stopSharing();
  }
  if (!openId) loadJobs();
});

loadJobs();
