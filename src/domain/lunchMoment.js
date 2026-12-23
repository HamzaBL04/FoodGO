"use strict";

const { ORDER_STATUS } = require('./orderState');

/**
 * Pure lunch-moment picker (ADR-0011 / US-44).
 * Input: today's own orders (any shape with status/orderId/createdAt/closure) and
 * the customer's restaurants (shape with orderingOpen/restaurantId). No DB, no clock.
 * First matching row wins; if two orders share a row, the newest (createdAt) wins.
 */
const PRIORITY = [
  { code: 'ON_THE_WAY', match: (o) => o.status === ORDER_STATUS.OUT_FOR_DELIVERY },
  { code: 'PACKED', match: (o) => o.status === ORDER_STATUS.ASSIGNED },
  { code: 'PREPARING', match: (o) => o.status === ORDER_STATUS.IN_PREPARATION },
  { code: 'ORDERED', match: (o) => o.status === ORDER_STATUS.SUBMITTED },
  { code: 'DELIVERED', match: (o) => o.status === ORDER_STATUS.DELIVERED },
  { code: 'ENDED', match: (o) => [ORDER_STATUS.CANCELLED, ORDER_STATUS.REJECTED, ORDER_STATUS.DELIVERY_FAILED].includes(o.status) },
];

function newest(orders) {
  return [...orders].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || String(b.orderId || '').localeCompare(String(a.orderId || '')))[0] || null;
}

function lunchMoment({ orders = [], restaurants = [] } = {}) {
  for (const row of PRIORITY) {
    const picked = newest(orders.filter(row.match));
    if (!picked) continue;
    const moment = { code: row.code, orderId: picked.orderId };
    if (row.code === 'ENDED') {
      moment.reasonCode = picked.closure?.reasonCode || picked.closedReasonCode || null;
      moment.reason = picked.closure?.reason || null;
      const r = restaurants.find((x) => x.restaurantId === picked.restaurantId);
      moment.orderingOpen = Boolean(r?.orderingOpen);
      moment.restaurantId = picked.restaurantId;
    }
    return moment;
  }

  if (!restaurants.length) return { code: 'NO_RESTAURANT', orderId: null };
  if (restaurants.some((r) => r.orderingOpen)) return { code: 'ORDERING_OPEN', orderId: null };
  return { code: 'CLOSED', orderId: null };
}

module.exports = { lunchMoment };
