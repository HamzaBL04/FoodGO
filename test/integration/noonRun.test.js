'use strict';

require('../helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createTestApp, signIn, signInCustomer, DEMO_ACCOUNTS } = require('../helpers');

async function setup() {
  const t = createTestApp();
  const base = `/api/v1/restaurants/${t.seed.darLella.restaurantId}`;
  const staff = await signIn(request, t.app, 'STAFF', DEMO_ACCOUNTS.darLellaStaff);
  const omar = await signInCustomer(request, t.app, DEMO_ACCOUNTS.omar.phone);
  const yasmine = await signInCustomer(request, t.app, DEMO_ACCOUNTS.yasmine.phone);
  const karim = await signIn(request, t.app, 'DELIVERY', DEMO_ACCOUNTS.karim);
  const { deliveryPersonnel } = (await request(t.app).get(`${base}/delivery-personnel`).set('Authorization', staff)).body;
  const karimPerson = deliveryPersonnel.find((p) => p.identity === DEMO_ACCOUNTS.karim.identity);
  const aminePerson = deliveryPersonnel.find((p) => p.identity === DEMO_ACCOUNTS.amine.identity);

  function post(url, body = {}, auth = staff) {
    return request(t.app).post(url).set('Authorization', auth).send(body);
  }
  function get(url, auth = staff) {
    return request(t.app).get(url).set('Authorization', auth);
  }
  async function placeOrder(customer = omar, paymentMethod = 'CASH_ON_DELIVERY') {
    const res = await post('/api/v1/customer/orders', {
      restaurantId: t.seed.darLella.restaurantId,
      items: [{ menuItemId: t.seed.darLella.items[0].menuItemId, quantity: 2 }],
      paymentMethod,
    }, customer).expect(201);
    return res.body.order;
  }
  async function startPrep(orderId) {
    return post(`${base}/orders/${orderId}/start-preparation`).expect(200);
  }
  function createRun(orderIds, deliveryPersonId = karimPerson.deliveryPersonId) {
    return post(`${base}/delivery-runs`, { deliveryPersonId, orderIds });
  }

  return { t, base, staff, omar, yasmine, karim, karimPerson, aminePerson, post, get, placeOrder, startPrep, createRun };
}

test('US-41/US-42 happy path: create run, start once, confirm each bag, run finished', async () => {
  const s = await setup();
  const o1 = await s.placeOrder(s.omar);
  const o2 = await s.placeOrder(s.yasmine);
  await s.startPrep(o1.orderId);
  await s.startPrep(o2.orderId);

  const created = await s.createRun([o1.orderId, o2.orderId]).expect(201);
  const run = created.body.run;
  assert.equal(run.deliveryPersonId, s.karimPerson.deliveryPersonId);
  assert.equal(run.stops.length >= 1, true);
  assert.equal(run.startedAt, null);

  const started = await s.post(`/api/v1/delivery/runs/${run.runId}/start`, {}, s.karim).expect(200);
  assert.ok(started.body.run.startedAt);

  // confirm each bag
  const current = (await s.get('/api/v1/delivery/runs/current', s.karim).expect(200)).body.run;
  const bags = current.stops.flatMap((st) => st.bags);
  assert.equal(bags.length, 2);
  for (const bag of bags) {
    await s.post(`/api/v1/delivery/assignments/${bag.assignmentId}/confirm`, { cashCollected: true }, s.karim).expect(200);
  }
  const after = (await s.get('/api/v1/delivery/runs/current', s.karim).expect(200)).body.run;
  assert.equal(after, null); // no unfinished run
  const listed = (await s.get(`${s.base}/delivery-runs`).expect(200)).body.runs;
  assert.equal(listed[0].finished, true);
});

test('US-41 all-or-none: one bad order means nothing assigned and error names the order', async () => {
  const s = await setup();
  const ok = await s.placeOrder(s.omar);
  await s.startPrep(ok.orderId);
  const badOrderId = 'ord_DOES_NOT_EXIST';

  const res = await s.createRun([ok.orderId, badOrderId]).expect(404);
  assert.match(res.body.error.message, /ord_DOES_NOT_EXIST/);

  // Nothing assigned
  const board = (await s.get(`${s.base}/orders`).expect(200)).body.orders;
  const row = board.find((o) => o.orderId === ok.orderId);
  assert.equal(row.status, 'IN_PREPARATION');
  assert.equal(row.delivery, null);

  // No run created
  const runs = (await s.get(`${s.base}/delivery-runs`).expect(200)).body.runs;
  assert.equal(runs.length, 0);
});

test('US-41: another restaurant order/courier refused; another courier cannot see or start run', async () => {
  const s = await setup();
  const o1 = await s.placeOrder(s.omar);
  await s.startPrep(o1.orderId);
  const created = await s.createRun([o1.orderId]).expect(201);
  const run = created.body.run;

  // another courier cannot see/start
  const amine = await signIn(request, s.t.app, 'DELIVERY', DEMO_ACCOUNTS.amine);
  const cur = (await s.get('/api/v1/delivery/runs/current', amine).expect(200)).body.run;
  assert.equal(cur, null);
  await s.post(`/api/v1/delivery/runs/${run.runId}/start`, {}, amine).expect(404);

  // wrong courier id refused
  const o2 = await s.placeOrder(s.yasmine);
  await s.startPrep(o2.orderId);
  const bad2 = await s.createRun([o2.orderId], 'dp_not_real').expect(409);
  assert.equal(bad2.body.error.code, 'DEL-001');
});

test('US-41: order still SUBMITTED is refused; starting twice is refused', async () => {
  const s = await setup();
  const o1 = await s.placeOrder(s.omar); // still SUBMITTED
  const res = await s.createRun([o1.orderId]).expect(409);
  assert.match(res.body.error.message, /IN_PREPARATION/);

  await s.startPrep(o1.orderId);
  const created = await s.createRun([o1.orderId]).expect(201);
  await s.post(`/api/v1/delivery/runs/${created.body.run.runId}/start`, {}, s.karim).expect(200);
  const second = await s.post(`/api/v1/delivery/runs/${created.body.run.runId}/start`, {}, s.karim).expect(409);
  assert.equal(second.body.error.code, 'DEL-001');
});

test('US-42: one failed bag does not stop others and stop becomes done', async () => {
  const s = await setup();
  // two orders same workplace (both omar? no - same customer ok, both Dar Lella workplace depends)
  // Use omar and yasmine (different customers, may be same or different workplace depending on seed)
  const o1 = await s.placeOrder(s.omar);
  const o2 = await s.placeOrder(s.yasmine);
  await s.startPrep(o1.orderId);
  await s.startPrep(o2.orderId);
  const run = (await s.createRun([o1.orderId, o2.orderId]).expect(201)).body.run;
  await s.post(`/api/v1/delivery/runs/${run.runId}/start`, {}, s.karim).expect(200);

  const current = (await s.get('/api/v1/delivery/runs/current', s.karim).expect(200)).body.run;
  const bags = current.stops.flatMap((st) => st.bags);
  // fail first, confirm second
  await s.post(`/api/v1/delivery/assignments/${bags[0].assignmentId}/fail`, { reasonCode: 'CUSTOMER_UNREACHABLE' }, s.karim).expect(200);
  await s.post(`/api/v1/delivery/assignments/${bags[1].assignmentId}/confirm`, { cashCollected: true }, s.karim).expect(200);

  const listed = (await s.get(`${s.base}/delivery-runs`).expect(200)).body.runs.find((r) => r.runId === run.runId);
  assert.equal(listed.finished, true);
  assert.equal(listed.doneStops, listed.stopCount);
});

test('US-41: total cash is sum of unpaid cash bags only', async () => {
  const s = await setup();
  const cashOrder = await s.placeOrder(s.omar, 'CASH_ON_DELIVERY');
  const epayOrder = await s.placeOrder(s.yasmine, 'E_PAYMENT');
  await s.startPrep(cashOrder.orderId);
  await s.startPrep(epayOrder.orderId);
  const run = (await s.createRun([cashOrder.orderId, epayOrder.orderId]).expect(201)).body.run;
  await s.post(`/api/v1/delivery/runs/${run.runId}/start`, {}, s.karim).expect(200);
  const current = (await s.get('/api/v1/delivery/runs/current', s.karim).expect(200)).body.run;
  // e-payment has no cash to collect; cash order is 2 x dish price.
  const cashOnly = current.stops.flatMap((st) => st.bags).filter((b) => b.cashToCollect > 0);
  assert.equal(cashOnly.length, 1);
  assert.equal(current.totalCashToCollect, cashOnly[0].cashToCollect);
  assert.ok(current.totalCashToCollect > 0);
});

test('US-41: change courier works before start and is refused after', async () => {
  const s = await setup();
  const o1 = await s.placeOrder(s.omar);
  await s.startPrep(o1.orderId);
  const run = (await s.createRun([o1.orderId], s.karimPerson.deliveryPersonId).expect(201)).body.run;

  const changed = await s.post(`${s.base}/delivery-runs/${run.runId}/courier`, { deliveryPersonId: s.aminePerson.deliveryPersonId }).expect(200);
  assert.equal(changed.body.run.deliveryPersonId, s.aminePerson.deliveryPersonId);

  // old courier cannot start
  await s.post(`/api/v1/delivery/runs/${run.runId}/start`, {}, s.karim).expect(404);

  const amine = await signIn(request, s.t.app, 'DELIVERY', DEMO_ACCOUNTS.amine);
  await s.post(`/api/v1/delivery/runs/${run.runId}/start`, {}, amine).expect(200);
  const afterStart = await s.post(`${s.base}/delivery-runs/${run.runId}/courier`, { deliveryPersonId: s.karimPerson.deliveryPersonId }).expect(409);
  assert.equal(afterStart.body.error.code, 'DEL-001');
});

test('US-41: single-order assignment still works', async () => {
  const s = await setup();
  const o1 = await s.placeOrder(s.omar);
  await s.startPrep(o1.orderId);
  const res = await s.post(`${s.base}/orders/${o1.orderId}/assign`, { deliveryPersonId: s.karimPerson.deliveryPersonId }).expect(200);
  assert.equal(res.body.order.status, 'ASSIGNED');
});
