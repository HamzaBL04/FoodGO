'use strict';

const { createTestApp, signIn, signInCustomer, DEMO_ACCOUNTS } = require('../helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const { labelName } = require('../../src/components/presenters');

const DAR_LELLA_CLOSES = '2026-11-02T23:30:00+01:00';

async function setup() {
  const t = createTestApp();
  const base = `/api/v1/restaurants/${t.seed.darLella.restaurantId}`;
  const s = {
    ...t,
    base,
    staff: await signIn(request, t.app, 'STAFF', DEMO_ACCOUNTS.darLellaStaff),
    customers: {
      omar: await signInCustomer(request, t.app, DEMO_ACCOUNTS.omar.phone),
      yasmine: await signInCustomer(request, t.app, DEMO_ACCOUNTS.yasmine.phone),
    },
    post: (url, body = {}, auth = s.staff) => request(t.app).post(url).set('Authorization', auth).send(body),
    get: (url, auth = s.staff) => request(t.app).get(url).set('Authorization', auth),
    order: async (who = 'omar', paymentMethod = 'CASH_ON_DELIVERY') => (await s.post('/api/v1/customer/orders', {
      restaurantId: t.seed.darLella.restaurantId, items: [{ menuItemId: t.seed.darLella.items[0].menuItemId, quantity: 2 }], paymentMethod,
    }, s.customers[who]).expect(201)).body.order,
    /** Moves the clock and signs staff in again: the morning session has expired by then. */
    at: async (iso) => {
      t.clock.set(iso);
      s.staff = await signIn(request, t.app, 'STAFF', DEMO_ACCOUNTS.darLellaStaff);
    },
    startAll: () => s.post(`${base}/orders/start-all`),
    board: async () => (await s.get(`${base}/orders`).expect(200)).body.orders,
    packing: async () => (await s.get(`${base}/kitchen/bags`).expect(200)).body.packing,
  };
  return s;
}

const numbers = (orders) => orders.map((o) => o.bagNumber).sort((a, b) => a - b);

test('US-39 / ADR-0010, BR-01: all orders start together from the exact deadline, not a minute before', async () => {
  const t = await setup();
  await t.order('omar');
  await t.order('yasmine');
  await t.at('2026-11-02T23:29:00+01:00');
  const early = await t.startAll();
  assert.equal(early.status, 409);
  assert.equal(early.body.error.code, 'DEL-001');
  assert.ok((await t.board()).every((o) => o.status === 'SUBMITTED' && o.bagNumber === null), 'nothing changed');

  await t.at(DAR_LELLA_CLOSES);
  assert.deepEqual((await t.startAll().expect(200)).body, { started: 2 });
  const board = await t.board();
  assert.ok(board.every((o) => o.status === 'IN_PREPARATION'));
  assert.deepEqual(numbers(board), [1, 2]);
});

test('US-39 / ADR-0010, D-04: moving the deadline earlier does not take away a promised right to cancel', async () => {
  const t = await setup();
  await t.order(); // this customer was promised 23:30
  await request(t.app).put(`${t.base}/settings`).set('Authorization', t.staff)
    .send({ orderingDeadline: '08:00', cashOnDeliveryEnabled: true, ePaymentEnabled: true }).expect(200);
  assert.equal((await t.startAll()).status, 409);
  const { startAll, orderingOpen } = (await t.get(`${t.base}/kitchen`).expect(200)).body.kitchen;
  assert.equal(orderingOpen, false);
  assert.deepEqual([startAll.waiting, startAll.allowed, startAll.from], [1, false, new Date(DAR_LELLA_CLOSES).toISOString()]);
});

test('US-39 / ADR-0010: pressing Start twice never renumbers or repeats a bag', async () => {
  const t = await setup();
  await t.order('omar');
  await t.order('yasmine');
  await t.at(DAR_LELLA_CLOSES);
  const [a, b] = await Promise.all([t.startAll(), t.startAll()]);
  assert.deepEqual([a.body.started, b.body.started].sort(), [0, 2]);
  assert.deepEqual(numbers(await t.board()), [1, 2]);
});

test('US-39 / ADR-0010: if one order cannot start, none does and nobody is notified', async () => {
  const t = await setup();
  await t.order('omar');
  await t.order('yasmine');
  await t.at(DAR_LELLA_CLOSES);
  const events = [];
  t.ctx.components.notifications.subscribe((e) => events.push(e));
  const real = t.ctx.repos.orders.giveBagNumber;
  let calls = 0;
  t.ctx.repos.orders.giveBagNumber = (...args) => {
    calls += 1;
    if (calls === 2) throw new Error('disk full');
    return real(...args);
  };
  assert.equal((await t.startAll()).status, 500);
  assert.ok((await t.board()).every((o) => o.status === 'SUBMITTED' && o.bagNumber === null));
  assert.equal(events.length, 0);
});

test('ADR-0010: a rejected order keeps its bag number, so it is never printed twice', async () => {
  const t = await setup();
  const first = await t.order();
  const second = await t.order();
  await t.post(`${t.base}/orders/${first.orderId}/start-preparation`).expect(200);
  await t.post(`${t.base}/orders/${first.orderId}/reject`, { reasonCode: 'SOLD_OUT' }).expect(200);
  const res = await t.post(`${t.base}/orders/${second.orderId}/start-preparation`).expect(200);
  assert.equal(res.body.order.bagNumber, 2);
  const { workplaces } = await t.packing();
  assert.deepEqual(workplaces.flatMap((w) => w.bags.map((b) => b.bagNumber)), [2], 'the rejected bag is not packed');
});

test('ADR-0010 / FR-19: an order assigned without "Start preparing" still gets a bag number, and the courier sees it', async () => {
  const t = await setup();
  const o = await t.order();
  const { deliveryPersonnel } = (await t.get(`${t.base}/delivery-personnel`)).body;
  const karim = deliveryPersonnel.find((p) => p.identity === DEMO_ACCOUNTS.karim.identity);
  const res = await t.post(`${t.base}/orders/${o.orderId}/assign`, { deliveryPersonId: karim.deliveryPersonId }).expect(200);
  assert.equal(res.body.order.bagNumber, 1);
  const courier = await signIn(request, t.app, 'DELIVERY', DEMO_ACCOUNTS.karim);
  const [job] = (await t.get('/api/v1/delivery/assignments', courier)).body.assignments;
  assert.equal(job.bagNumber, 1);
  const { assignment } = (await t.get(`/api/v1/delivery/assignments/${job.assignmentId}`, courier).expect(200)).body;
  assert.equal(assignment.order.bagNumber, 1);
  assert.equal((await t.packing()).workplaces[0].bags.length, 1, 'still in the kitchen until the courier leaves');
  await t.post(`/api/v1/delivery/assignments/${job.assignmentId}/start`, {}, courier).expect(200);
  assert.deepEqual((await t.packing()).workplaces, []);
});

test('ADR-0010: bag numbers start again for each restaurant and each day', async () => {
  const t = await setup();
  await t.order();
  await t.at(DAR_LELLA_CLOSES);
  await t.startAll().expect(200);
  await t.at('2026-11-03T08:00:00+01:00');
  t.customers.omar = await signInCustomer(request, t.app, DEMO_ACCOUNTS.omar.phone);
  const next = await t.order();
  const res = await t.post(`${t.base}/orders/${next.orderId}/start-preparation`).expect(200);
  assert.equal(res.body.order.bagNumber, 1);
});

test('ADR-0010: the database itself refuses two bags with the same number', async () => {
  const t = await setup();
  await t.order();
  await t.order();
  assert.throws(() => t.db.prepare('UPDATE orders SET bag_number = 7').run(), /UNIQUE/);
});

test('US-40 / BR-15, ADR-0010: a label shows first name and initial, workplace, dishes and cash, never the phone or full name', async () => {
  const t = await setup();
  await t.order('omar', 'CASH_ON_DELIVERY');
  await t.order('omar', 'E_PAYMENT');
  await t.order('yasmine');
  await t.at(DAR_LELLA_CLOSES);
  await t.startAll().expect(200);
  const packing = await t.packing();
  const bags = packing.workplaces.flatMap((w) => w.bags);
  assert.deepEqual(bags.map((b) => b.bagNumber), [1, 2, 3], 'bags of one workplace have neighbouring numbers');
  assert.deepEqual(Object.keys(bags[0]).sort(), ['assignable', 'bagNumber', 'cashToCollect', 'customerName', 'items', 'orderId', 'status']);
  assert.ok(bags.every((b) => /^\S+ \p{Lu}\.$/u.test(b.customerName)));
  const omar = bags.filter((b) => b.customerName.startsWith('Omar'));
  assert.equal(omar.filter((b) => b.cashToCollect === 0).length, 1, 'the paid order has nothing to collect');
  assert.equal(omar.filter((b) => b.cashToCollect > 0).length, 1);
  assert.equal(bags[0].items[0].quantity, 2);
  const board = await t.board();
  const text = JSON.stringify(packing);
  for (const o of board) {
    assert.ok(!text.includes(o.customer.phoneNumber));
    assert.ok(!text.includes(o.customer.fullName));
  }
});

test('US-39, US-40 / BR-09, BR-15: only this restaurant\'s staff can start orders or see bags', async () => {
  const t = await setup();
  await t.order();
  await t.at(DAR_LELLA_CLOSES);
  const other = await signIn(request, t.app, 'STAFF', DEMO_ACCOUNTS.kramSnackStaff);
  const courier = await signIn(request, t.app, 'DELIVERY', DEMO_ACCOUNTS.karim);
  for (const auth of [other, courier]) {
    assert.equal((await t.post(`${t.base}/orders/start-all`, {}, auth)).status, 403);
    assert.equal((await t.get(`${t.base}/kitchen/bags`, auth)).status, 403);
  }
  assert.equal((await t.board())[0].status, 'SUBMITTED');
});

test('ADR-0010: label names are shortened safely, and the label template prints no phone', () => {
  assert.equal(labelName('Omar Ben Salah'), 'Omar B.');
  assert.equal(labelName('  Élodie   élan '), 'Élodie É.');
  assert.equal(labelName('Yasmine'), 'Yasmine');
  const source = fs.readFileSync(path.join(__dirname, '../../src/public/js/kitchen.js'), 'utf8');
  assert.doesNotMatch(source, /phoneNumber|fullName/);
});
