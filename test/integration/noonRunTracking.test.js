'use strict';

require('../helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createTestApp, signIn, signInCustomer, DEMO_ACCOUNTS } = require('../helpers');

const V1 = '/api/v1';

async function placeOrder(app, seed, { phone = DEMO_ACCOUNTS.omar.phone, destinationLocation } = {}) {
  const customer = await signInCustomer(request, app, phone);
  const r = seed.darLella;
  const body = {
    restaurantId: r.restaurantId,
    items: [{ menuItemId: r.items[0].menuItemId, quantity: 2 }],
    paymentMethod: 'CASH_ON_DELIVERY',
    ...(destinationLocation ? { destinationLocation } : {}),
  };
  const res = await request(app).post(`${V1}/customer/orders`).set('Authorization', customer).send(body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { customer, order: res.body.order };
}

async function setupRun() {
  const t = createTestApp();
  const { app, seed } = t;
  const base = `${V1}/restaurants/${seed.darLella.restaurantId}`;
  const staff = await signIn(request, app, 'STAFF', DEMO_ACCOUNTS.darLellaStaff);
  const karim = await signIn(request, app, 'DELIVERY', DEMO_ACCOUNTS.karim);
  const amine = await signIn(request, app, 'DELIVERY', DEMO_ACCOUNTS.amine);
  const { deliveryPersonnel } = (await request(app).get(`${base}/delivery-personnel`).set('Authorization', staff)).body;
  const karimId = deliveryPersonnel.find((p) => p.identity === DEMO_ACCOUNTS.karim.identity).deliveryPersonId;

  const o1 = await placeOrder(app, seed, { phone: DEMO_ACCOUNTS.omar.phone, destinationLocation: { latitude: 36.8340, longitude: 10.3030 } });
  const o2 = await placeOrder(app, seed, { phone: DEMO_ACCOUNTS.yasmine.phone, destinationLocation: { latitude: 36.8350, longitude: 10.3050 } });
  await request(app).post(`${base}/orders/${o1.order.orderId}/start-preparation`).set('Authorization', staff).expect(200);
  await request(app).post(`${base}/orders/${o2.order.orderId}/start-preparation`).set('Authorization', staff).expect(200);

  const created = await request(app).post(`${base}/delivery-runs`).set('Authorization', staff)
    .send({ deliveryPersonId: karimId, orderIds: [o1.order.orderId, o2.order.orderId] });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const run = created.body.run;
  const started = await request(app).post(`${V1}/delivery/runs/${run.runId}/start`).set('Authorization', karim);
  assert.equal(started.status, 200, JSON.stringify(started.body));

  return { ...t, base, staff, karim, amine, karimId, run: started.body.run, o1, o2 };
}

function principalForCustomer(ctx, orderId) {
  const o = ctx.repos.orders.findTrackingContext(orderId);
  return { role: 'CUSTOMER', subjectId: o.customerId };
}

test('US-43 / ADR-0011: only the current stop gets live position/ETA (tracking + visibleTo)', async () => {
  const s = await setupRun();
  const events = [];
  s.ctx.components.notifications.subscribe((e) => events.push(e));

  const ping = await request(s.app).post(`${V1}/delivery/runs/${s.run.runId}/location`).set('Authorization', s.karim)
    .send({ latitude: 36.8352, longitude: 10.3038, accuracyMeters: 20 });
  assert.equal(ping.status, 200, JSON.stringify(ping.body));
  assert.equal(ping.body.location.recorded, true);

  // stop 1 customer sees courier + eta
  const t1 = await request(s.app).get(`${V1}/customer/orders/${s.o1.order.orderId}/tracking`).set('Authorization', s.o1.customer);
  assert.equal(t1.status, 200);
  assert.equal(t1.body.tracking.stop.isCurrent, true);
  assert.equal(t1.body.tracking.courier.lat, 36.8352);
  assert.ok(t1.body.tracking.etaMinutes >= 2);

  // stop 2 customer sees no courier, no eta, no path, not live
  const t2 = await request(s.app).get(`${V1}/customer/orders/${s.o2.order.orderId}/tracking`).set('Authorization', s.o2.customer);
  assert.equal(t2.status, 200);
  assert.equal(t2.body.tracking.stop.isCurrent, false);
  assert.equal(t2.body.tracking.stop.number, 2);
  assert.equal(t2.body.tracking.courier, null);
  assert.equal(t2.body.tracking.etaMinutes, null);
  assert.equal(t2.body.tracking.distanceKm, null);
  assert.equal(t2.body.tracking.path, null);
  assert.equal(t2.body.tracking.live, false);

  // event stream filter: stop 1 gets location event, stop 2 does not
  const locEvents = events.filter((e) => e.type === 'DeliveryLocationUpdated');
  assert.ok(locEvents.length >= 1);
  const stop1Event = locEvents.find((e) => e.orderId === s.o1.order.orderId);
  const stop2Event = locEvents.find((e) => e.orderId === s.o2.order.orderId);
  assert.ok(stop1Event);
  assert.equal(stop2Event, undefined);
  const p1 = principalForCustomer(s.ctx, s.o1.order.orderId);
  assert.equal(s.ctx.components.notifications.visibleTo(p1, stop1Event), true);
  // no stop2 event was published, so stop 2 never receives location data via SSE
});

test('US-43 / ADR-0011: after stop 1 is done, stop 2 becomes current and receives position', async () => {
  const s = await setupRun();
  const current = (await request(s.app).get(`${V1}/delivery/runs/current`).set('Authorization', s.karim).expect(200)).body.run;
  const stop1Bags = current.stops.find((st) => st.number === 1).bags;
  for (const bag of stop1Bags) {
    await request(s.app).post(`${V1}/delivery/assignments/${bag.assignmentId}/confirm`).set('Authorization', s.karim)
      .send({ cashCollected: true }).expect(200);
  }

  const ping = await request(s.app).post(`${V1}/delivery/runs/${s.run.runId}/location`).set('Authorization', s.karim)
    .send({ latitude: 36.8360, longitude: 10.3045 });
  assert.equal(ping.status, 200);
  assert.equal(ping.body.location.recorded, true);

  const t2 = await request(s.app).get(`${V1}/customer/orders/${s.o2.order.orderId}/tracking`).set('Authorization', s.o2.customer);
  assert.equal(t2.status, 200);
  assert.equal(t2.body.tracking.stop.isCurrent, true);
  assert.equal(t2.body.tracking.courier.lat, 36.8360);
  assert.ok(t2.body.tracking.etaMinutes >= 2);
});

test('US-43 / ADR-0011: another courier cannot post run location; old route refuses run bag but works for single delivery', async () => {
  const s = await setupRun();
  // wrong courier
  const wrong = await request(s.app).post(`${V1}/delivery/runs/${s.run.runId}/location`).set('Authorization', s.amine)
    .send({ latitude: 36.8352, longitude: 10.3038 });
  assert.equal(wrong.status, 404);

  // old route refuses a run bag
  const current = (await request(s.app).get(`${V1}/delivery/runs/current`).set('Authorization', s.karim).expect(200)).body.run;
  const bag = current.stops[0].bags[0];
  const oldRoute = await request(s.app).post(`${V1}/delivery/assignments/${bag.assignmentId}/location`).set('Authorization', s.karim)
    .send({ latitude: 36.8352, longitude: 10.3038 });
  assert.equal(oldRoute.status, 409);
  assert.match(oldRoute.body.error.message, /Noon Run/);

  // old route still works for a single delivery
  const single = await placeOrder(s.app, s.seed, { phone: DEMO_ACCOUNTS.omar.phone, destinationLocation: { latitude: 36.8340, longitude: 10.3030 } });
  const { assignmentId, courier } = await (async () => {
    const assigned = await request(s.app).post(`${s.base}/orders/${single.order.orderId}/assign`).set('Authorization', s.staff)
      .send({ deliveryPersonId: s.karimId });
    assert.equal(assigned.status, 200);
    const assignmentId = assigned.body.order.delivery.assignmentId;
    const started = await request(s.app).post(`${V1}/delivery/assignments/${assignmentId}/start`).set('Authorization', s.karim);
    assert.equal(started.status, 200);
    return { assignmentId, courier: s.karim };
  })();
  const ok = await request(s.app).post(`${V1}/delivery/assignments/${assignmentId}/location`).set('Authorization', courier)
    .send({ latitude: 36.8352, longitude: 10.3038 });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.location.recorded, true);
});
