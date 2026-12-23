"use strict";
const test = require('node:test');
const assert = require('node:assert/strict');
const { lunchMoment } = require('../../src/domain/lunchMoment');

const R = { restaurantId: 'r1', orderingOpen: true };
const closed = { restaurantId: 'r1', orderingOpen: false };
const order = (over) => ({ orderId: 'o1', restaurantId: 'r1', createdAt: '2026-11-02T08:00:00Z', status: 'SUBMITTED', ...over });

test('Lunch moment (US-44): ON_THE_WAY wins over all other rows', () => {
  assert.deepEqual(lunchMoment({ orders: [order({ status: 'OUT_FOR_DELIVERY', orderId: 'o9' })], restaurants: [R] }),
    { code: 'ON_THE_WAY', orderId: 'o9' });
});

test('Lunch moment (US-44): PACKED row', () => {
  assert.deepEqual(lunchMoment({ orders: [order({ status: 'ASSIGNED' })], restaurants: [R] }).code, 'PACKED');
});

test('Lunch moment (US-44): PREPARING row', () => {
  assert.deepEqual(lunchMoment({ orders: [order({ status: 'IN_PREPARATION' })], restaurants: [R] }).code, 'PREPARING');
});

test('Lunch moment (US-44): ORDERED row (SUBMITTED, even after deadline context is carried by restaurants)', () => {
  assert.deepEqual(lunchMoment({ orders: [order({ status: 'SUBMITTED' })], restaurants: [closed] }).code, 'ORDERED');
});

test('Lunch moment (US-44): DELIVERED row', () => {
  assert.deepEqual(lunchMoment({ orders: [order({ status: 'DELIVERED' })], restaurants: [R] }).code, 'DELIVERED');
});

test('Lunch moment (US-44): ENDED row returns reason and whether ordering is still open', () => {
  const m = lunchMoment({ orders: [order({ status: 'CANCELLED', closure: { reasonCode: 'CUSTOMER_CANCELLED', reason: 'Cancelled by you' } })], restaurants: [R] });
  assert.equal(m.code, 'ENDED');
  assert.equal(m.orderId, 'o1');
  assert.equal(m.reasonCode, 'CUSTOMER_CANCELLED');
  assert.equal(m.reason, 'Cancelled by you');
  assert.equal(m.orderingOpen, true);
});

test('Lunch moment (US-44): ORDERING_OPEN when no order today and a restaurant is open', () => {
  assert.deepEqual(lunchMoment({ orders: [], restaurants: [R] }), { code: 'ORDERING_OPEN', orderId: null });
});

test('Lunch moment (US-44): CLOSED when no order today and every restaurant is closed', () => {
  assert.deepEqual(lunchMoment({ orders: [], restaurants: [closed] }), { code: 'CLOSED', orderId: null });
});

test('Lunch moment (US-44): NO_RESTAURANT when customer has no restaurant', () => {
  assert.deepEqual(lunchMoment({ orders: [], restaurants: [] }), { code: 'NO_RESTAURANT', orderId: null });
});

test('Lunch moment (US-44): row priority wins when customer has two orders (urgent first)', () => {
  const orders = [
    order({ orderId: 'old-prep', status: 'IN_PREPARATION', createdAt: '2026-11-02T07:00:00Z' }),
    order({ orderId: 'new-sub', status: 'SUBMITTED', createdAt: '2026-11-02T09:00:00Z' }),
  ];
  const m = lunchMoment({ orders, restaurants: [R] });
  assert.equal(m.code, 'PREPARING');
  assert.equal(m.orderId, 'old-prep');
});

test('Lunch moment (US-44): newest wins when two orders share a row', () => {
  const orders = [
    order({ orderId: 'older', status: 'SUBMITTED', createdAt: '2026-11-02T07:00:00Z' }),
    order({ orderId: 'newer', status: 'SUBMITTED', createdAt: '2026-11-02T08:30:00Z' }),
  ];
  const m = lunchMoment({ orders, restaurants: [R] });
  assert.equal(m.code, 'ORDERED');
  assert.equal(m.orderId, 'newer');
});
