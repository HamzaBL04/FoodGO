'use strict';

const { createTestApp, signIn, signInCustomer, DEMO_ACCOUNTS } = require('../helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

const V1 = '/api/v1';

async function order(app, seed, { restaurant = 'darLella', phone = DEMO_ACCOUNTS.omar.phone, method = 'CASH_ON_DELIVERY' } = {}) {
  const customer = await signInCustomer(request, app, phone);
  const r = seed[restaurant];
  const res = await request(app).post(`${V1}/customer/orders`).set('Authorization', customer).send({
    restaurantId: r.restaurantId,
    items: [{ menuItemId: r.items[0].menuItemId, quantity: 2 }],
    paymentMethod: method,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { customer, order: res.body.order };
}

const lellaStaff = (app) => signIn(request, app, 'STAFF', DEMO_ACCOUNTS.darLellaStaff);

async function enableEPayment(app, seed) {
  const staff = await lellaStaff(app);
  const settings = await request(app).get(`${V1}/restaurants/${seed.darLella.restaurantId}/settings`).set('Authorization', staff);
  await request(app).put(`${V1}/restaurants/${seed.darLella.restaurantId}/settings`).set('Authorization', staff)
    .send({ ...settings.body.settings, ePaymentEnabled: true }).expect(200);
}

// ---------- cancel (ADR-0008, US-29) ----------

test('ADR-0008 US-29: a customer cancels a cash order before the deadline; payment becomes VOID', async () => {
  const { app, seed, ctx } = createTestApp();
  const seen = [];
  ctx.components.notifications.subscribe((e) => seen.push(`${e.type}:${e.status || ''}`));
  const { customer, order: o } = await order(app, seed);
  assert.equal(o.cancellable, true);

  const res = await request(app).post(`${V1}/customer/orders/${o.orderId}/cancel`).set('Authorization', customer);
  assert.equal(res.status, 200);
  assert.equal(res.body.order.status, 'CANCELLED');
  assert.equal(res.body.order.statusLabel, 'Cancelled');
  assert.equal(res.body.order.paymentStatus, 'VOID');
  assert.equal(res.body.order.cancellable, false);
  assert.equal(res.body.order.closure.reasonCode, 'CUSTOMER_CANCELLED');
  assert.equal(ctx.repos.orders.findCurrentPayment(o.orderId).status, 'VOID', 'D-03: payment row and projection agree');
  assert.ok(seen.includes('OrderStatusChanged:CANCELLED'));

  // Staff still see it on the board, closed, with nothing left to do.
  const board = await request(app).get(`${V1}/restaurants/${seed.darLella.restaurantId}/orders`).set('Authorization', await lellaStaff(app));
  const entry = board.body.orders.find((x) => x.orderId === o.orderId);
  assert.equal(entry.status, 'CANCELLED');
  assert.deepEqual(entry.allowedNext, []);

  // Cancelling twice is refused.
  const again = await request(app).post(`${V1}/customer/orders/${o.orderId}/cancel`).set('Authorization', customer);
  assert.equal(again.status, 409);
});

test('ADR-0008 US-29: cancelling an e-payment order refunds it in the sandbox', async () => {
  const { app, seed, ctx } = createTestApp();
  await enableEPayment(app, seed);
  const { customer, order: o } = await order(app, seed, { method: 'E_PAYMENT' });
  assert.equal(o.paymentStatus, 'PAID');
  const res = await request(app).post(`${V1}/customer/orders/${o.orderId}/cancel`).set('Authorization', customer);
  assert.equal(res.status, 200);
  assert.equal(res.body.order.paymentStatus, 'REFUNDED');
  assert.match(ctx.repos.orders.findCurrentPayment(o.orderId).providerReference, /^DEMOPAY-REFUND-/);
});

test('ADR-0008 US-29: if the refund fails, the cancel rolls back and the order stays open', async () => {
  const { app, seed, ctx } = createTestApp();
  await enableEPayment(app, seed);
  const { customer, order: o } = await order(app, seed, { method: 'E_PAYMENT' });
  ctx.adapters.payment.setAvailable(false);
  const res = await request(app).post(`${V1}/customer/orders/${o.orderId}/cancel`).set('Authorization', customer);
  assert.equal(res.status, 503);
  const after = await request(app).get(`${V1}/customer/orders/${o.orderId}`).set('Authorization', customer);
  assert.equal(after.body.order.status, 'SUBMITTED');
  assert.equal(after.body.order.paymentStatus, 'PAID');
});

test('ADR-0008 US-29: no cancel after the deadline (server clock), after preparation starts, or on someone else\'s order', async () => {
  const { app, seed, clock } = createTestApp(); // Monday 08:00; Kram Snack closes at 10:30
  const { customer, order: kram } = await order(app, seed, { restaurant: 'kramSnack', phone: DEMO_ACCOUNTS.yasmine.phone });

  // Another customer cannot see or cancel it.
  const omar = await signInCustomer(request, app, DEMO_ACCOUNTS.omar.phone);
  assert.equal((await request(app).post(`${V1}/customer/orders/${kram.orderId}/cancel`).set('Authorization', omar)).status, 404);

  // At exactly the deadline it is refused (same boundary as ordering, U-8).
  clock.set('2026-11-02T10:30:00+01:00');
  const late = await request(app).post(`${V1}/customer/orders/${kram.orderId}/cancel`).set('Authorization', customer);
  assert.equal(late.status, 409);
  assert.equal(late.body.error.code, 'ORDER-001');
  const view = await request(app).get(`${V1}/customer/orders/${kram.orderId}`).set('Authorization', customer);
  assert.equal(view.body.order.cancellable, false);

  // Once the restaurant has started, the customer can no longer cancel.
  clock.set('2026-11-02T08:00:00+01:00');
  const { customer: c2, order: o2 } = await order(app, seed);
  await request(app).post(`${V1}/restaurants/${seed.darLella.restaurantId}/orders/${o2.orderId}/start-preparation`)
    .set('Authorization', await lellaStaff(app)).expect(200);
  const started = await request(app).post(`${V1}/customer/orders/${o2.orderId}/cancel`).set('Authorization', c2);
  assert.equal(started.status, 409);
  assert.equal(started.body.error.code, 'DEL-001');

  // Staff and delivery people cannot use the customer route.
  const staffTry = await request(app).post(`${V1}/customer/orders/${o2.orderId}/cancel`).set('Authorization', await lellaStaff(app));
  assert.equal(staffTry.status, 403);
});

// ---------- reject (ADR-0008) ----------

test('ADR-0008: a restaurant rejects an order with a reason the customer sees', async () => {
  const { app, seed, ctx } = createTestApp();
  const { customer, order: o } = await order(app, seed);
  const staff = await lellaStaff(app);
  await request(app).post(`${V1}/restaurants/${seed.darLella.restaurantId}/orders/${o.orderId}/start-preparation`).set('Authorization', staff).expect(200);

  const res = await request(app).post(`${V1}/restaurants/${seed.darLella.restaurantId}/orders/${o.orderId}/reject`)
    .set('Authorization', staff).send({ reasonCode: 'SOLD_OUT', note: 'No more couscous today' });
  assert.equal(res.status, 200);
  assert.equal(res.body.order.status, 'REJECTED');

  const mine = await request(app).get(`${V1}/customer/orders/${o.orderId}`).set('Authorization', customer);
  assert.equal(mine.body.order.statusLabel, 'Rejected by the restaurant');
  assert.deepEqual(
    { reason: mine.body.order.closure.reason, note: mine.body.order.closure.note },
    { reason: 'Sold out', note: 'No more couscous today' },
  );
  assert.equal(mine.body.order.paymentStatus, 'VOID');
  const audit = ctx.repos.platform.recentAudit(5).find((e) => e.action === 'ORDER_REJECTED');
  assert.equal(audit.entityId, o.orderId);
});

test('ADR-0008: reject needs a known reason, the right restaurant, and no courier yet', async () => {
  const { app, seed } = createTestApp();
  const { order: o } = await order(app, seed);
  const staff = await lellaStaff(app);
  const url = `${V1}/restaurants/${seed.darLella.restaurantId}/orders/${o.orderId}/reject`;

  assert.equal((await request(app).post(url).set('Authorization', staff).send({})).status, 400);
  assert.equal((await request(app).post(url).set('Authorization', staff).send({ reasonCode: 'CUSTOMER_UNREACHABLE' })).status, 400);

  // Kram Snack staff cannot reach Dar Lella's order (BR-09, D-10).
  const kramStaff = await signIn(request, app, 'STAFF', DEMO_ACCOUNTS.kramSnackStaff);
  assert.equal((await request(app).post(url).set('Authorization', kramStaff).send({ reasonCode: 'SOLD_OUT' })).status, 403);

  await request(app).post(`${V1}/restaurants/${seed.darLella.restaurantId}/orders/${o.orderId}/assign`)
    .set('Authorization', staff).send({ deliveryPersonId: seed.darLella.couriers.karimId }).expect(200);
  const late = await request(app).post(url).set('Authorization', staff).send({ reasonCode: 'SOLD_OUT' });
  assert.equal(late.status, 409);
});

// ---------- failed delivery (ADR-0008, US-20) ----------

async function outForDelivery(app, seed) {
  const placed = await order(app, seed);
  const staff = await lellaStaff(app);
  const assigned = await request(app).post(`${V1}/restaurants/${seed.darLella.restaurantId}/orders/${placed.order.orderId}/assign`)
    .set('Authorization', staff).send({ deliveryPersonId: seed.darLella.couriers.karimId });
  const assignmentId = assigned.body.order.delivery.assignmentId;
  const karim = await signIn(request, app, 'DELIVERY', DEMO_ACCOUNTS.karim);
  await request(app).post(`${V1}/delivery/assignments/${assignmentId}/start`).set('Authorization', karim).expect(200);
  return { ...placed, assignmentId, karim };
}

test('ADR-0008 US-20: the courier marks a delivery failed and the admin sees it', async () => {
  const { app, seed } = createTestApp();
  const { customer, order: o, assignmentId, karim } = await outForDelivery(app, seed);

  const res = await request(app).post(`${V1}/delivery/assignments/${assignmentId}/fail`).set('Authorization', karim)
    .send({ reasonCode: 'CUSTOMER_UNREACHABLE', note: 'Phone off, reception closed' });
  assert.equal(res.status, 200);
  assert.equal(res.body.assignment.status, 'FAILED');
  assert.equal(res.body.assignment.order.status, 'DELIVERY_FAILED');
  assert.equal(res.body.assignment.order.closure.reason, 'Customer could not be reached');

  // Cash was never collected, so the payment stays as it was (the rest stays open, ADR-0008).
  const mine = await request(app).get(`${V1}/customer/orders/${o.orderId}`).set('Authorization', customer);
  assert.equal(mine.body.order.status, 'DELIVERY_FAILED');
  assert.equal(mine.body.order.paymentStatus, 'PENDING');

  // A failed delivery cannot then be confirmed.
  const confirm = await request(app).post(`${V1}/delivery/assignments/${assignmentId}/confirm`).set('Authorization', karim).send({ cashCollected: true });
  assert.equal(confirm.status, 409);

  const admin = await signIn(request, app, 'ADMIN', DEMO_ACCOUNTS.admin);
  const monitor = await request(app).get(`${V1}/admin/monitor`).set('Authorization', admin);
  assert.equal(monitor.body.failedDeliveries.length, 1);
  const f = monitor.body.failedDeliveries[0];
  assert.deepEqual(
    { orderId: f.orderId, restaurant: f.restaurantName, courier: f.deliveryPersonName, reason: f.reason, note: f.note },
    { orderId: o.orderId, restaurant: 'Dar Lella', courier: 'Karim Dridi', reason: 'Customer could not be reached', note: 'Phone off, reception closed' },
  );
  assert.equal('customerName' in f, false, 'no customer details on the admin monitor');
  const lella = monitor.body.restaurants.find((r) => r.name === 'Dar Lella');
  assert.equal(lella.today.DELIVERY_FAILED, 1);
});

test('ADR-0008 US-20: only the assignee, only on the way, only with a known reason', async () => {
  const { app, seed } = createTestApp();
  const { assignmentId, karim } = await outForDelivery(app, seed);
  const url = `${V1}/delivery/assignments/${assignmentId}/fail`;

  assert.equal((await request(app).post(url).set('Authorization', karim).send({ reasonCode: 'SOLD_OUT' })).status, 400);
  const amine = await signIn(request, app, 'DELIVERY', DEMO_ACCOUNTS.amine);
  assert.equal((await request(app).post(url).set('Authorization', amine).send({ reasonCode: 'OTHER' })).status, 404);

  // Not yet started: refused.
  const { order: o2 } = await order(app, seed, { phone: DEMO_ACCOUNTS.yasmine.phone });
  const staff = await lellaStaff(app);
  const a2 = await request(app).post(`${V1}/restaurants/${seed.darLella.restaurantId}/orders/${o2.orderId}/assign`)
    .set('Authorization', staff).send({ deliveryPersonId: seed.darLella.couriers.karimId });
  const notStarted = await request(app).post(`${V1}/delivery/assignments/${a2.body.order.delivery.assignmentId}/fail`)
    .set('Authorization', karim).send({ reasonCode: 'OTHER' });
  assert.equal(notStarted.status, 409);
});

// ---------- forecast (FR-31) ----------

test('ADR-0008 FR-31: cancelled and rejected orders are left out of the forecast input; failed deliveries stay in', async () => {
  const { app, seed, ctx } = createTestApp();
  const today = '2026-11-02';
  const sold = () => ctx.repos.orders.dailyItemQuantities(seed.darLella.restaurantId, today, '2026-11-03')
    .reduce((sum, r) => sum + r.quantity, 0);

  const a = await order(app, seed); // 2 portions
  const b = await order(app, seed, { phone: DEMO_ACCOUNTS.yasmine.phone }); // 2 portions
  const failed = await outForDelivery(app, seed); // 2 portions
  assert.equal(sold(), 6);

  await request(app).post(`${V1}/customer/orders/${a.order.orderId}/cancel`).set('Authorization', a.customer).expect(200);
  await request(app).post(`${V1}/restaurants/${seed.darLella.restaurantId}/orders/${b.order.orderId}/reject`)
    .set('Authorization', await lellaStaff(app)).send({ reasonCode: 'KITCHEN_CLOSED' }).expect(200);
  await request(app).post(`${V1}/delivery/assignments/${failed.assignmentId}/fail`).set('Authorization', failed.karim)
    .send({ reasonCode: 'OTHER' }).expect(200);
  assert.equal(sold(), 2, 'only the failed delivery was cooked');
});
