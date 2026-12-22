'use strict';

const { createTestApp, signIn, signInCustomer, DEMO_ACCOUNTS } = require('../helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

const base = (seed) => `/api/v1/restaurants/${seed.darLella.restaurantId}`;

async function setup(options) {
  const t = createTestApp(options);
  const staff = await signIn(request, t.app, 'STAFF', DEMO_ACCOUNTS.darLellaStaff);
  const customer = await signInCustomer(request, t.app, DEMO_ACCOUNTS.omar.phone);
  const [first, second] = t.seed.darLella.items;
  return {
    ...t, staff, customer, first, second,
    kitchen: async () => (await request(t.app).get(`${base(t.seed)}/kitchen`).set('Authorization', staff).expect(200)).body.kitchen,
    order: async (lines) => (await request(t.app).post('/api/v1/customer/orders').set('Authorization', customer).send({
      restaurantId: t.seed.darLella.restaurantId,
      items: lines.map(([item, quantity]) => ({ menuItemId: item.menuItemId, quantity })),
      paymentMethod: 'CASH_ON_DELIVERY',
    }).expect(201)).body.order,
  };
}

const orderedOf = (kitchen, item) => kitchen.dishes.find((d) => d.menuItemId === item.menuItemId)?.ordered;

test('US-35 / FR-15: the kitchen totals match the tickets on the order board exactly', async () => {
  const t = await setup({ historyDays: 7 });
  await t.order([[t.first, 3], [t.second, 1]]);
  await t.order([[t.first, 2]]);
  const k = await t.kitchen();
  const { orders } = (await request(t.app).get(`${base(t.seed)}/orders`).set('Authorization', t.staff)).body;
  const tickets = orders.flatMap((o) => o.items);
  assert.equal(orderedOf(k, t.first), 5);
  assert.equal(orderedOf(k, t.second), 1);
  assert.equal(k.totals.ordered, tickets.reduce((s, i) => s + i.quantity, 0));
  assert.equal(k.totals.orders, orders.length);
  assert.equal(k.dishes[0].menuItemId, t.first.menuItemId, 'the largest number comes first');
});

test('US-35 / ADR-0008: cancelled and rejected orders are not cooked, so they are not counted', async () => {
  const t = await setup();
  await t.order([[t.first, 1]]);
  const cancelled = await t.order([[t.first, 4]]);
  const rejected = await t.order([[t.first, 6]]);
  assert.equal(orderedOf(await t.kitchen(), t.first), 11);
  await request(t.app).post(`/api/v1/customer/orders/${cancelled.orderId}/cancel`).set('Authorization', t.customer).send({}).expect(200);
  await request(t.app).post(`${base(t.seed)}/orders/${rejected.orderId}/reject`).set('Authorization', t.staff).send({ reasonCode: 'SOLD_OUT' }).expect(200);
  const k = await t.kitchen();
  assert.equal(orderedOf(k, t.first), 1);
  assert.deepEqual([k.totals.orders, k.totals.ordered], [1, 1]);
});

test('US-35: orders already started stay in the total', async () => {
  const t = await setup();
  const o = await t.order([[t.first, 2]]);
  await request(t.app).post(`${base(t.seed)}/orders/${o.orderId}/start-preparation`).set('Authorization', t.staff).send({}).expect(200);
  assert.equal(orderedOf(await t.kitchen(), t.first), 2);
});

test('US-35 / FR-07: a dish renamed during the day still counts once, under its new name', async () => {
  const t = await setup();
  await t.order([[t.first, 2]]);
  await request(t.app).patch(`${base(t.seed)}/menu/items/${t.first.menuItemId}`).set('Authorization', t.staff).send({ name: 'Couscous du jour' }).expect(200);
  await t.order([[t.first, 3]]);
  const cooking = (await t.kitchen()).dishes.filter((d) => d.ordered > 0);
  assert.deepEqual(cooking.map((d) => [d.name, d.ordered]), [['Couscous du jour', 5]]);
});

test('US-35 / FR-07: a dish removed from the menu is still cooked for the orders that have it', async () => {
  const t = await setup();
  await t.order([[t.first, 2]]);
  await request(t.app).delete(`${base(t.seed)}/menu/items/${t.first.menuItemId}`).set('Authorization', t.staff).expect(204);
  const k = await t.kitchen();
  assert.equal(orderedOf(k, t.first), 2);
  assert.equal(k.totals.ordered, 2);
});

test('US-35 / FR-31, BR-01: before the deadline the clock suggests Plan, with today\'s forecast', async () => {
  const t = await setup({ historyDays: 28 });
  const k = await t.kitchen();
  assert.equal(k.serviceDate, '2026-11-02');
  assert.deepEqual([k.weekday, k.orderingOpen, k.suggestedView], ['Monday', true, 'plan']);
  const f = t.ctx.components.forecast.buildForecast(t.seed.darLella.restaurantId);
  assert.ok(k.totals.expected > 10);
  assert.equal(k.totals.expected, f.totals.expected, 'same numbers as the Prep forecast tab');
});

test('US-35 / FR-31, BR-01: after the deadline it suggests Cook and stays on today, orders and forecast', async () => {
  const t = await setup({ historyDays: 28 });
  await t.order([[t.first, 3]]);
  const morning = await t.kitchen();
  t.clock.set('2026-11-02T23:30:00+01:00'); // exactly the deadline: closed (U-8)
  const staff = await signIn(request, t.app, 'STAFF', DEMO_ACCOUNTS.darLellaStaff); // the morning session has expired
  const k = (await request(t.app).get(`${base(t.seed)}/kitchen`).set('Authorization', staff).expect(200)).body.kitchen;
  assert.deepEqual([k.serviceDate, k.orderingOpen, k.minutesLeft, k.suggestedView], ['2026-11-02', false, 0, 'cook']);
  assert.deepEqual(k.dishes, morning.dishes);
  assert.equal(t.ctx.components.forecast.buildForecast(t.seed.darLella.restaurantId).serviceDate, '2026-11-03', 'the Prep forecast tab has moved on');
});

test('US-35 / FR-31: with no history, or on a usually closed day, there is no forecast and it says so', async () => {
  const fresh = await (await setup()).kitchen();
  assert.equal(fresh.totals.expected, null);
  assert.match(fresh.forecastNote, /no order history/);
  const sunday = await (await setup({ historyDays: 28, at: '2026-11-01T08:00:00+01:00' })).kitchen();
  assert.equal(sunday.serviceDate, '2026-11-01');
  assert.ok(sunday.dishes.every((d) => d.forecast === null));
  assert.match(sunday.forecastNote, /No orders on Sundays/);
});

test('US-35 / FR-31: if the forecast fails, the cooking totals still work', async () => {
  const t = await setup({ historyDays: 7 });
  await t.order([[t.first, 2]]);
  t.ctx.components.forecast.expectedOn = () => { throw new Error('boom'); };
  const k = await t.kitchen();
  assert.equal(orderedOf(k, t.first), 2);
  assert.match(k.forecastNote, /not available/);
});

test('US-35 / BR-09, BR-15: only this restaurant\'s staff can open it, and it carries no customer data', async () => {
  const t = await setup();
  await t.order([[t.first, 2]]);
  const url = `${base(t.seed)}/kitchen`;
  const other = await signIn(request, t.app, 'STAFF', DEMO_ACCOUNTS.kramSnackStaff);
  assert.equal((await request(t.app).get(url).set('Authorization', other)).status, 403);
  assert.equal((await request(t.app).get(url).set('Authorization', t.customer)).status, 403);
  assert.equal((await request(t.app).get(url)).status, 401);
  assert.doesNotMatch(JSON.stringify(await t.kitchen()), /\+216|Omar/);
  const kramUrl = `/api/v1/restaurants/${t.seed.kramSnack.restaurantId}/kitchen`;
  const kram = (await request(t.app).get(kramUrl).set('Authorization', other).expect(200)).body.kitchen;
  assert.equal(kram.totals.ordered, 0, 'another restaurant never sees these orders');
});
