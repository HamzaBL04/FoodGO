import { api, bagLabel, esc, tnd, time, toast, showError, requireSession, mountTopbar, onLiveEvents, statusChip, closureNote, reasonOptions, FAILED_DELIVERY_REASONS } from './api.js';
import { createDeliveryMap, etaBadge } from './map.js';

const session = await requireSession('DELIVERY');
mountTopbar(session);
const $ = (s) => document.querySelector(s);
let openId = null;
let watchId = null;
let activeMap = null;
let shareErrorShown = false;

// ---------- my deliveries (FR-20, BR-08) ----------
async function loadJobs() {
  try {
    const { assignments } = await api('/delivery/assignments');
    const finished = (a) => a.status === 'COMPLETED' || a.status === 'FAILED';
    const active = assignments.filter((a) => !finished(a));
    const done = assignments.filter(finished).slice(0, 5);
    const card = (a) => `<button class="job ${finished(a) ? 'done' : ''}" data-id="${esc(a.assignmentId)}">
        <div style="display:flex;justify-content:space-between;gap:1rem"><span class="order-id">${a.bagNumber ? `${bagLabel(a.bagNumber)} · ` : ''}${esc(a.orderId)}</span>${statusChip(a.orderStatus)}</div>
        <div><strong>${esc(a.customerName)}</strong>, ${esc(a.destination)}${a.destinationZone ? ` · ${esc(a.destinationZone)}` : ''}</div>
        <div class="muted">${a.status === 'FAILED' ? 'Could not deliver' : a.paymentMethod === 'CASH_ON_DELIVERY' && a.paymentStatus !== 'PAID' ? `Collect ${tnd(a.total)} in cash` : 'Already paid'}</div>
      </button>`;
    $('#jobs').innerHTML = (active.length ? active.map(card).join('') : '<div class="empty"><h2>Nothing to deliver right now</h2><p>New assignments appear here automatically.</p></div>')
      + (done.length ? `<h3 style="margin-top:2rem">Finished recently</h3>${done.map(card).join('')}` : '');
    for (const b of document.querySelectorAll('.job')) b.addEventListener('click', () => openJob(b.dataset.id));
  } catch (err) {
    showError(err);
  }
}

// ---------- live location sharing (ADR-0009) ----------
function stopSharing() {
  if (watchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  shareErrorShown = false;
}

async function postLocation(assignmentId, position) {
  try {
    await api(`/delivery/assignments/${encodeURIComponent(assignmentId)}/location`, {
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

function startSharing(assignmentId) {
  if (!navigator.geolocation) {
    toast('This browser cannot share your location.', 'error');
    return;
  }
  watchId = navigator.geolocation.watchPosition(
    (position) => postLocation(assignmentId, position),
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
  if (status) status.textContent = 'Starting live location…';
}

function locationControl(a) {
  if (a.status !== 'STARTED') return '';
  const sharing = watchId !== null;
  return `<div class="location-share">
      <button class="secondary small" id="share-location" ${sharing ? 'hidden' : ''}>Share my live location</button>
      <span class="location-status" id="share-status">${sharing ? 'Sharing your live location with the customer' : ''}</span>
      <span class="muted">Optional · only while you are on the way, and only for your assigned customer</span>
    </div>`;
}

// ---------- one delivery (FR-21, FR-22, FR-23) ----------
/** The one action available at each stage of a delivery (BR-11). */
function actionFor(a, cash) {
  if (a.status === 'ASSIGNED') return `<button class="big" id="start">I picked it up, start delivery</button>`;
  if (a.status === 'COMPLETED') return `<p class="chip ok">Delivered at ${time(a.completedAt)}</p>`;
  if (a.status === 'FAILED') return `<p class="chip bad">Marked as not delivered at ${time(a.completedAt)}</p>${closureNote(a.order.closure)}`;
  const cashBox = cash ? `<label class="check collect"><input type="checkbox" id="cash" checked> I collected ${tnd(a.payment.amountToCollect)} in cash</label>` : '';
  // ADR-0008 / US-20: the assignee can record that the delivery failed, with a reason.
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

function wireJobActions(id) {
  $('#start')?.addEventListener('click', () => step(`/delivery/assignments/${id}/start`, {}, 'Delivery started. The customer can see you are on the way.'));
  $('#confirm')?.addEventListener('click', () => step(`/delivery/assignments/${id}/confirm`, { cashCollected: $('#cash') ? $('#cash').checked : undefined }, 'Delivery confirmed'));
  $('#fail-open')?.addEventListener('click', () => {
    $('#fail-form').hidden = false;
    $('#fail-open').hidden = true;
  });
  $('#fail-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const { reasonCode, note } = Object.fromEntries(new FormData(e.target));
    step(`/delivery/assignments/${id}/fail`, note ? { reasonCode, note } : { reasonCode }, 'Recorded as not delivered. The restaurant and the admin can see it.');
  });
  $('#share-location')?.addEventListener('click', () => startSharing(id));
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
    $('#detail').innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:baseline"><h1 class="order-id" style="font-size:2rem">${esc(a.order.orderId)}</h1>${statusChip(a.order.status)}</div>
      ${cash && (a.status === 'ASSIGNED' || a.status === 'STARTED') ? `<div class="collect">Collect ${tnd(a.payment.amountToCollect)} in cash</div>` : ''}
      <dl class="facts panel">
        <dt>Pick up at</dt><dd>${esc(a.pickup.restaurantName)}</dd><span class="muted">${esc([a.pickup.address, a.pickup.zone].filter(Boolean).join(' · '))}</span>
        <dt>Deliver to</dt><dd>${esc(a.customer.fullName)}</dd><span class="muted">${esc([a.customer.destination, a.customer.destinationZone].filter(Boolean).join(' · '))}</span>
        <dt>Phone</dt><dd><a href="tel:${esc(a.customer.phoneNumber)}">${esc(a.customer.phoneNumber)}</a></dd>
        ${a.order.bagNumber ? `<dt>Label on the bag</dt><dd>${bagLabel(a.order.bagNumber)}</dd>` : ''}
        <dt>In the bag</dt><dd style="font-size:1rem">${a.order.items.map((i) => `${i.quantity} × ${esc(i.name)}`).join('<br>')}</dd>
      </dl>
      <div class="tracking-panel">
        <div class="tracking-head"><strong>Delivery map</strong><span id="tracking-eta"></span></div>
        <div class="delivery-map" id="tracking-map"></div>
      </div>
      ${locationControl(a)}
      <div style="margin-top:1rem">${action}</div>`;
    $('#list-view').hidden = true;
    $('#detail-view').hidden = false;
    wireJobActions(id);
    mountTracking(id);
  } catch (err) {
    showError(err);
  }
}

async function step(path, body, message) {
  try {
    await api(path, { method: 'POST', body });
    stopSharing();
    toast(message);
    openJob(openId);
  } catch (err) {
    showError(err);
  }
}

$('#back').addEventListener('click', () => {
  stopSharing();
  if (activeMap) {
    activeMap.destroy();
    activeMap = null;
  }
  openId = null;
  $('#detail-view').hidden = true;
  $('#list-view').hidden = false;
  loadJobs();
});

onLiveEvents((type, event) => {
  if (type === 'DeliveryAssigned') toast(`New delivery: order ${event.orderId}`);
  if (type === 'DeliveryStatusChanged' && (event.status === 'DELIVERED' || event.status === 'DELIVERY_FAILED')) stopSharing();
  if (!openId) loadJobs();
});

loadJobs();
