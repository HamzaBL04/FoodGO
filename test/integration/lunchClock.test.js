"use strict";
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createTestApp, signIn, signInCustomer, DEMO_ACCOUNTS } = require('../helpers');

const before = '2026-11-02T10:29:00+01:00';
const atDeadline = '2026-11-02T10:30:00+01:00';
const after = '2026-11-02T10:31:00+01:00';

async function kramId(app, token) {
  const res = await request(app).get('/api/v1/customer/restaurants').set('Authorization', token).expect(200);
  const kram = res.body.restaurants.find((r) => r.name.toLowerCase().includes('kram')) || res.body.restaurants[0];
  return kram.restaurantId;
}
async function place(app, token, restaurantId, paymentMethod = 'CASH_ON_DELIVERY') {
  const menu = await request(app).get(`/api/v1/customer/restaurants/${restaurantId}/menu`).set('Authorization', token).expect(200);
  const item = menu.body.items.find((i) => i.available);
  const res = await request(app).post('/api/v1/customer/orders').set('Authorization', token)
    .send({ restaurantId, items: [{ menuItemId: item.menuItemId, quantity: 1 }], paymentMethod });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { order: res.body.order, menuItem: item };
}

test('Lunch Clock (US-44): /customer/today returns moment, todays orders, restaurants, usual=null and server time', async () => {
  const { app } = createTestApp({ at: before });
  const token = await signInCustomer(request, app, DEMO_ACCOUNTS.nour.phone);
  const res = await request(app).get('/api/v1/customer/today').set('Authorization', token).expect(200);
  assert.equal(res.body.moment.code, 'ORDERING_OPEN');
  assert.equal(res.body.serviceDate, '2026-11-02');
  assert.ok(res.body.serverTime.includes('2026-11-02'));
  assert.deepEqual(res.body.orders, []);
  assert.ok(Array.isArray(res.body.restaurants));
  assert.equal(res.body.usual, null);
});

test('Lunch Clock (US-44): one minute before deadline is ORDERING_OPEN / at deadline CLOSED / one minute after CLOSED', async () => {
  const { app, clock } = createTestApp({ at: before });
  const token = await signInCustomer(request, app, DEMO_ACCOUNTS.nour.phone);
  const r1 = await request(app).get('/api/v1/customer/today').set('Authorization', token).expect(200);
  assert.equal(r1.body.moment.code, 'ORDERING_OPEN');
  assert.equal(r1.body.restaurants.some((r) => r.orderingOpen), true);

  clock.set(atDeadline);
  const token2 = await signInCustomer(request, app, DEMO_ACCOUNTS.nour.phone);
  const r2 = await request(app).get('/api/v1/customer/today').set('Authorization', token2).expect(200);
  assert.equal(r2.body.moment.code, 'CLOSED');
  assert.ok(r2.body.restaurants.every((r) => !r.orderingOpen));

  clock.set(after);
  const token3 = await signInCustomer(request, app, DEMO_ACCOUNTS.nour.phone);
  const r3 = await request(app).get('/api/v1/customer/today').set('Authorization', token3).expect(200);
  assert.equal(r3.body.moment.code, 'CLOSED');
});

test('Lunch Clock (US-44): ORDERED after placing, then ENDED after cancel with reason and orderingOpen flag', async () => {
  const { app } = createTestApp({ at: before });
  const token = await signInCustomer(request, app, DEMO_ACCOUNTS.nour.phone);
  const restaurantId = await kramId(app, token);
  const { order } = await place(app, token, restaurantId);
  const r1 = await request(app).get('/api/v1/customer/today').set('Authorization', token).expect(200);
  assert.equal(r1.body.moment.code, 'ORDERED');
  assert.equal(r1.body.moment.orderId, order.orderId);

  await request(app).post(`/api/v1/customer/orders/${order.orderId}/cancel`).set('Authorization', token).expect(200);
  const r2 = await request(app).get('/api/v1/customer/today').set('Authorization', token).expect(200);
  assert.equal(r2.body.moment.code, 'ENDED');
  assert.equal(r2.body.moment.reasonCode, 'CUSTOMER_CANCELLED');
  assert.equal(r2.body.moment.orderingOpen, true);
});

test('Lunch Clock (US-45): usual shows last delivered order with todays price and unavailable/removed items; null when no history', async () => {
  const { app, clock, ctx, db } = createTestApp({ at: before });
  const token = await signInCustomer(request, app, DEMO_ACCOUNTS.nour.phone);
  const restaurantId = await kramId(app, token);
  const none = await request(app).get('/api/v1/customer/today').set('Authorization', token).expect(200);
  assert.equal(none.body.usual, null);

  const { order, menuItem } = await place(app, token, restaurantId);
  clock.set('2026-11-02T10:45:00+01:00');
  const staff = await signIn(request, app, 'STAFF', DEMO_ACCOUNTS.kramSnackStaff);
  await request(app).post(`/api/v1/restaurants/${restaurantId}/orders/${order.orderId}/start-preparation`).set('Authorization', staff).expect(200);
  // assign
  const people = await request(app).get(`/api/v1/restaurants/${restaurantId}/delivery-personnel`).set('Authorization', staff).expect(200);
  const dp = people.body.deliveryPersonnel[0];
  await request(app).post(`/api/v1/restaurants/${restaurantId}/orders/${order.orderId}/assign`).set('Authorization', staff).send({ deliveryPersonId: dp.deliveryPersonId }).expect(200);
  let dToken, asg;
  for (const acc of [DEMO_ACCOUNTS.sami, DEMO_ACCOUNTS.karim, DEMO_ACCOUNTS.amine]) {
    const tok = await signIn(request, app, 'DELIVERY', acc);
    const jobs = await request(app).get('/api/v1/delivery/assignments').set('Authorization', tok).expect(200);
    const found = jobs.body.assignments.find((a) => a.orderId === order.orderId);
    if (found) { dToken = tok; asg = found; break; }
  }
  assert.ok(asg, 'delivery assignment found');
  await request(app).post(`/api/v1/delivery/assignments/${asg.assignmentId}/start`).set('Authorization', dToken).expect(200);
  await request(app).post(`/api/v1/delivery/assignments/${asg.assignmentId}/confirm`).set('Authorization', dToken).send({ cashCollected: true }).expect(200);

  clock.set('2026-11-03T09:00:00+01:00');
  const tokenNext = await signInCustomer(request, app, DEMO_ACCOUNTS.nour.phone);
  const res = await request(app).get('/api/v1/customer/today').set('Authorization', tokenNext).expect(200);
  assert.ok(res.body.usual);
  assert.equal(res.body.usual.restaurant.restaurantId, restaurantId);
  const usualItem = res.body.usual.items.find((i) => i.menuItemId === menuItem.menuItemId);
  assert.ok(usualItem);
  assert.equal(usualItem.name, menuItem.name);

  // price changed
  const newPrice = Number((usualItem.unitPrice + 1).toFixed(3));
  const newPriceMillimes = Math.round(newPrice * 1000);
  db.prepare("UPDATE menu_item SET price_millimes = ? WHERE menu_item_id = ? AND restaurant_id = ?").run(newPriceMillimes, menuItem.menuItemId, restaurantId);
  // make one dish unavailable and another removed by repo for test setup
  const menu = await request(app).get(`/api/v1/customer/restaurants/${restaurantId}/menu`).set('Authorization', tokenNext).expect(200);
  const other = menu.body.items.find((i) => i.menuItemId !== menuItem.menuItemId);
  if (other) {
    db.prepare("UPDATE menu_item SET available = 0 WHERE menu_item_id = ? AND restaurant_id = ?").run(other.menuItemId, restaurantId);
  }
  // create a removed-item case by inserting a fake delivered order item snapshot? easier: remove another real menu item and ensure usual excludes it
  const removable = menu.body.items.find((i) => i.menuItemId !== menuItem.menuItemId && i.menuItemId !== other?.menuItemId);
  if (removable) {
    // mark removed in DB
    db.prepare('UPDATE menu_item SET removed = 1, available = 0 WHERE menu_item_id = ? AND restaurant_id = ?').run(removable.menuItemId, restaurantId);
  }

  // Build a synthetic "usual" source by placing+delivering another order containing removed/unavailable items is complex.
  // Instead verify the three usual rules via direct component call after setting menu states.
  // (coverage + behavior): unavailable/removed names surfaced.
  const clockNow = clock.now();
  // insert a past delivered order with items: menuItem (price changed), other (unavailable), removable (removed)
  const { newId, newOrderId } = require('../../src/domain/ids');
  const orderId = newOrderId();
  const t = clockNow.toISOString();
  ctx.repos.unitOfWork(() => {
    ctx.repos.orders.insertOrder({
      orderId, customerId: db.prepare("select customer_id from customer where phone_number=?").get(DEMO_ACCOUNTS.nour.phone).customer_id,
      restaurantId, status: 'DELIVERED', totalMillimes: 1000, paymentMethod: 'CASH_ON_DELIVERY', paymentStatus: 'PAID',
      createdAt: t, serviceDate: '2026-11-02', deadlineSnapshot: '2026-11-02T09:30:00.000Z', clientRequestId: null,
      destinationLat: null, destinationLng: null, destinationSource: null,
    });
    ctx.repos.orders.insertOrderItem({ orderItemId: newId('oi'), orderId, menuItemId: menuItem.menuItemId, nameSnapshot: menuItem.name, quantity: 1, unitPriceMillimes: Math.round(menuItem.price * 1000) });
    if (other) ctx.repos.orders.insertOrderItem({ orderItemId: newId('oi'), orderId, menuItemId: other.menuItemId, nameSnapshot: other.name, quantity: 1, unitPriceMillimes: Math.round(other.price * 1000) });
    if (removable) ctx.repos.orders.insertOrderItem({ orderItemId: newId('oi'), orderId, menuItemId: removable.menuItemId, nameSnapshot: removable.name, quantity: 1, unitPriceMillimes: Math.round(removable.price * 1000) });
    db.prepare("UPDATE orders SET status='DELIVERED', updated_at=?, closed_at=? WHERE order_id=?").run(t, t, orderId);
  });
  const res2 = await request(app).get('/api/v1/customer/today').set('Authorization', tokenNext).expect(200);
  assert.ok(res2.body.usual);
  const changed = res2.body.usual.items.find((i) => i.menuItemId === menuItem.menuItemId);
  assert.equal(changed.unitPrice, newPrice);
  if (other) assert.ok(res2.body.usual.unavailableItems.includes(other.name));
  if (removable) assert.ok(res2.body.usual.removedItems.includes(removable.name));
});

test('Lunch Clock (US-44): usual is null when customer no longer eligible, and never returns other customer orders', async () => {
  const { app, clock, db } = createTestApp({ at: before });
  const nourTok = await signInCustomer(request, app, DEMO_ACCOUNTS.nour.phone);
  const yasmine = await signInCustomer(request, app, DEMO_ACCOUNTS.yasmine.phone);
  const restaurantId = await kramId(app, nourTok);
  const { order } = await place(app, nourTok, restaurantId);
  const yasmineToday = await request(app).get('/api/v1/customer/today').set('Authorization', yasmine).expect(200);
  assert.equal(yasmineToday.body.orders.some((o) => o.orderId === order.orderId), false);

  clock.set('2026-11-03T09:00:00+01:00');
  const nourNext = await signInCustomer(request, app, DEMO_ACCOUNTS.nour.phone);
  const nourId = db.prepare("select customer_id from customer where phone_number=?").get(DEMO_ACCOUNTS.nour.phone).customer_id;
  db.prepare("UPDATE restaurant_customer SET eligible = 0 WHERE restaurant_id = ? AND customer_id = ?").run(restaurantId, nourId);
  const res = await request(app).get('/api/v1/customer/today').set('Authorization', nourNext).expect(200);
  assert.equal(res.body.usual, null);
});

test('Lunch Clock (US-44): staff and delivery get 403 on /customer/today', async () => {
  const { app } = createTestApp({ at: before });
  const staff = await signIn(request, app, 'STAFF', DEMO_ACCOUNTS.kramSnackStaff);
  const delivery = await signIn(request, app, 'DELIVERY', DEMO_ACCOUNTS.sami);
  await request(app).get('/api/v1/customer/today').set('Authorization', staff).expect(403);
  await request(app).get('/api/v1/customer/today').set('Authorization', delivery).expect(403);
});
