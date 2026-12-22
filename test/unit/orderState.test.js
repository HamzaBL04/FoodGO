'use strict';

require('../helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { transition, canTransition, allowedNext, labelOf, isClosed, NOT_COOKED, ORDER_STATUS: S } = require('../../src/domain/orderState');
const { reasonLabel, assertReason, REJECT_REASONS } = require('../../src/domain/closeReasons');
const { CashOnDeliveryStrategy, EPaymentStrategy } = require('../../src/components/paymentComponent');
const { createSandboxPaymentAdapter } = require('../../src/adapters/paymentAdapter');
const { visibleTo, createNotificationComponent } = require('../../src/components/notificationComponent');
const { AppError } = require('../../src/domain/errors');

const courier = { role: 'DELIVERY', subjectId: 'dlv_1' };
const assignment = (status = 'ASSIGNED') => ({ deliveryPersonId: 'dlv_1', status });

test('happy path transitions are allowed', () => {
  assert.equal(transition(S.SUBMITTED, S.IN_PREPARATION), S.IN_PREPARATION);
  assert.equal(transition(S.IN_PREPARATION, S.ASSIGNED, { assignment: assignment() }), S.ASSIGNED);
  assert.equal(transition(S.ASSIGNED, S.OUT_FOR_DELIVERY, { assignment: assignment('STARTED') }), S.OUT_FOR_DELIVERY);
  assert.equal(transition(S.OUT_FOR_DELIVERY, S.DELIVERED, { assignment: assignment('STARTED'), actor: courier }), S.DELIVERED);
});

test('illegal transitions are inexpressible (BR-14)', () => {
  assert.throws(() => transition(S.SUBMITTED, S.DELIVERED), AppError);
  assert.throws(() => transition(S.DELIVERED, S.SUBMITTED), AppError);
  assert.throws(() => transition(S.CANCELLED, S.SUBMITTED), AppError, 'end states cannot be left (ADR-0008)');
  assert.throws(() => transition(S.DELIVERY_FAILED, S.DELIVERED), AppError);
  assert.equal(canTransition(S.DELIVERED, S.OUT_FOR_DELIVERY), false);
});

test('BR-10 / I-9: no assignment, no dispatch', () => {
  assert.throws(() => transition(S.IN_PREPARATION, S.ASSIGNED, {}), /BR-10/);
  assert.throws(() => transition(S.ASSIGNED, S.OUT_FOR_DELIVERY, { assignment: assignment('ASSIGNED') }), /BR-10/);
});

test('BR-11: only the assigned delivery person can confirm delivery', () => {
  const ctx = { assignment: assignment('STARTED'), actor: { role: 'DELIVERY', subjectId: 'dlv_2' } };
  assert.throws(() => transition(S.OUT_FOR_DELIVERY, S.DELIVERED, ctx), /BR-11/);
  assert.throws(() => transition(S.OUT_FOR_DELIVERY, S.DELIVERED, { assignment: assignment('STARTED'), actor: { role: 'STAFF', subjectId: 'dlv_1' } }), /BR-11/);
});

test('labels and allowed next states', () => {
  assert.deepEqual(allowedNext(S.SUBMITTED), ['IN_PREPARATION', 'ASSIGNED', 'CANCELLED', 'REJECTED']);
  assert.deepEqual(allowedNext(S.REJECTED), []);
  assert.deepEqual(allowedNext(S.DELIVERED), []);
  assert.equal(labelOf(S.OUT_FOR_DELIVERY), 'On the way');
  assert.equal(labelOf('UNKNOWN'), 'UNKNOWN');
});

test('ADR-0008: cancel needs the customer and an open deadline', () => {
  const customer = { role: 'CUSTOMER', subjectId: 'c1' };
  assert.equal(transition(S.SUBMITTED, S.CANCELLED, { actor: customer, deadlineOpen: true }), S.CANCELLED);
  assert.throws(() => transition(S.SUBMITTED, S.CANCELLED, { actor: customer, deadlineOpen: false }), /ADR-0008/);
  assert.throws(() => transition(S.SUBMITTED, S.CANCELLED, { actor: { role: 'STAFF' }, deadlineOpen: true }), /ADR-0008/);
  assert.throws(() => transition(S.IN_PREPARATION, S.CANCELLED, { actor: customer, deadlineOpen: true }), AppError);
});

test('ADR-0008: reject needs staff and a reason, and only before assignment', () => {
  const staff = { role: 'STAFF', subjectId: 's1' };
  assert.equal(transition(S.SUBMITTED, S.REJECTED, { actor: staff, reasonCode: 'SOLD_OUT' }), S.REJECTED);
  assert.equal(transition(S.IN_PREPARATION, S.REJECTED, { actor: staff, reasonCode: 'OTHER' }), S.REJECTED);
  assert.throws(() => transition(S.SUBMITTED, S.REJECTED, { actor: staff }), /ADR-0008/);
  assert.throws(() => transition(S.ASSIGNED, S.REJECTED, { actor: staff, reasonCode: 'SOLD_OUT' }), AppError);
});

test('ADR-0008: only the assignee marks a delivery failed, with a reason', () => {
  const ctx = { assignment: assignment('STARTED'), actor: courier, reasonCode: 'CUSTOMER_UNREACHABLE' };
  assert.equal(transition(S.OUT_FOR_DELIVERY, S.DELIVERY_FAILED, ctx), S.DELIVERY_FAILED);
  assert.throws(() => transition(S.OUT_FOR_DELIVERY, S.DELIVERY_FAILED, { ...ctx, reasonCode: undefined }), /ADR-0008/);
  assert.throws(() => transition(S.OUT_FOR_DELIVERY, S.DELIVERY_FAILED, { ...ctx, actor: { role: 'DELIVERY', subjectId: 'dlv_2' } }), /ADR-0008/);
  assert.throws(() => transition(S.ASSIGNED, S.DELIVERY_FAILED, ctx), AppError);
});

test('ADR-0008: end states, labels and reasons', () => {
  assert.equal(isClosed(S.CANCELLED), true);
  assert.equal(isClosed(S.DELIVERED), false);
  assert.deepEqual([...NOT_COOKED], ['CANCELLED', 'REJECTED']);
  assert.equal(labelOf(S.REJECTED), 'Rejected by the restaurant');
  assert.equal(reasonLabel('SOLD_OUT'), 'Sold out');
  assert.equal(reasonLabel(null), null);
  assert.equal(reasonLabel('LEGACY'), 'LEGACY');
  assert.throws(() => assertReason(REJECT_REASONS, 'CUSTOMER_UNREACHABLE'), (e) => e.code === 'VAL-001');
});

test('ADR-0008 Strategy: cancelling voids cash and refunds e-payment through the adapter', () => {
  assert.deepEqual(new CashOnDeliveryStrategy().atCancellation(), { status: 'VOID', providerReference: null });
  const adapter = createSandboxPaymentAdapter();
  const s = new EPaymentStrategy(adapter);
  const r = s.atCancellation({ order: { orderId: 'FG-9' }, payment: { providerReference: 'DEMOPAY-FG-9-X', amountMillimes: 9000 } });
  assert.equal(r.status, 'REFUNDED');
  assert.match(r.providerReference, /^DEMOPAY-REFUND-FG-9-/);
  assert.throws(() => s.atCancellation({ order: { orderId: 'FG-9' }, payment: { amountMillimes: 0 } }), (e) => e.code === 'PAY-001');
  adapter.setAvailable(false);
  assert.throws(() => s.atCancellation({ order: { orderId: 'FG-9' }, payment: { amountMillimes: 9000 } }), (e) => e.code === 'PAY-002');
});

test('Strategy: cash is pending at checkout and paid only when collected', () => {
  const s = new CashOnDeliveryStrategy();
  assert.deepEqual(s.atCheckout(), { status: 'PENDING', providerReference: null });
  assert.equal(s.atDelivery({ order: { orderId: 'FG-1' }, cashCollected: false }), null);
  assert.deepEqual(s.atDelivery({ order: { orderId: 'FG-1' }, cashCollected: true }), { status: 'PAID', providerReference: 'CASH-FG-1' });
});

test('Strategy: e-payment captures through the adapter at checkout', () => {
  const adapter = createSandboxPaymentAdapter();
  const s = new EPaymentStrategy(adapter);
  const r = s.atCheckout({ order: { orderId: 'FG-2', totalMillimes: 14500 } });
  assert.equal(r.status, 'PAID');
  assert.match(r.providerReference, /^DEMOPAY-FG-2-/);
  assert.equal(s.atDelivery(), null);
  adapter.failNextCapture();
  assert.throws(() => s.atCheckout({ order: { orderId: 'FG-3', totalMillimes: 100 } }), /declined/);
  adapter.setAvailable(false);
  assert.throws(() => s.atCheckout({ order: { orderId: 'FG-4', totalMillimes: 100 } }), (e) => e.code === 'PAY-002');
  adapter.setAvailable(true);
  assert.throws(() => s.atCheckout({ order: { orderId: 'FG-5', totalMillimes: 0 } }), (e) => e.code === 'PAY-001');
});

test('BR-15: event visibility per role', () => {
  const e = { type: 'OrderStatusChanged', orderId: 'FG-1', customerId: 'c1', restaurantId: 'r1', deliveryPersonId: 'd1' };
  assert.equal(visibleTo({ role: 'CUSTOMER', subjectId: 'c1' }, e), true);
  assert.equal(visibleTo({ role: 'CUSTOMER', subjectId: 'c2' }, e), false);
  assert.equal(visibleTo({ role: 'STAFF', restaurantId: 'r1' }, e), true);
  assert.equal(visibleTo({ role: 'STAFF', restaurantId: 'r2' }, e), false);
  assert.equal(visibleTo({ role: 'DELIVERY', subjectId: 'd1' }, e), true);
  assert.equal(visibleTo({ role: 'DELIVERY', subjectId: 'd1' }, { ...e, deliveryPersonId: undefined }), false);
  assert.equal(visibleTo({ role: 'ADMIN', subjectId: 'a' }, e), false);
  assert.equal(visibleTo(null, e), false);
});

test('Observer: a failing listener never breaks publishing', () => {
  const errors = [];
  const notes = createNotificationComponent({ notificationAdapter: { notify: () => {} }, logger: { error: (m) => errors.push(m) } });
  const seen = [];
  notes.subscribe(() => {
    throw new Error('boom');
  });
  notes.subscribe((ev) => seen.push(ev.type));
  notes.publish('OrderSubmitted', { orderId: 'FG-1' });
  assert.deepEqual(seen, ['OrderSubmitted']);
  assert.equal(errors.length, 1);
});

test('ADR-0008: the browser reason lists mirror src/domain/closeReasons.js', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const browser = fs.readFileSync(path.join(__dirname, '../../src/public/js/api.js'), 'utf8');
  const { FAILED_DELIVERY_REASONS } = require('../../src/domain/closeReasons');
  for (const [name, list] of [['REJECT_REASONS', REJECT_REASONS], ['FAILED_DELIVERY_REASONS', FAILED_DELIVERY_REASONS]]) {
    const block = browser.slice(browser.indexOf(`export const ${name} = {`), browser.indexOf('};', browser.indexOf(`export const ${name} = {`)));
    for (const [code, label] of Object.entries(list)) {
      assert.ok(block.includes(`${code}: '${label}'`), `${name}.${code} differs between server and browser`);
    }
    assert.equal((block.match(/^\s+[A-Z_]+:/gm) || []).length, Object.keys(list).length, `${name} has extra browser entries`);
  }
});
