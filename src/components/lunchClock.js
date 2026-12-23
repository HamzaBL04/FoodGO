"use strict";

const { localDateString } = require('../domain/deadline');
const { lunchMoment } = require('../domain/lunchMoment');
const { fromMillimes } = require('../domain/money');
const { menuItemView } = require('./presenters');

/**
 * Lunch Clock (ADR-0011 / US-44, US-45).
 * Read-only: tells the customer which moment of lunch it is and suggests a usual.
 */
function createLunchClock({ repos, clock, customer, orders }) {
  function usualFor(customerId, restaurants) {
    // Most recent delivered order across restaurants where customer is still registered+eligible.
    let best = null;
    for (const r of restaurants) {
      const membership = repos.customers.findMembership(r.restaurantId, customerId);
      if (!membership || membership.status !== 'ACTIVE' || membership.eligible !== 1) continue;
      const last = repos.orders.findLastDeliveredForCustomer(customerId, r.restaurantId);
      if (!last) continue;
      if (!best || String(last.createdAt) > String(best.createdAt)) best = { order: last, restaurant: r };
    }
    if (!best) return null;

    const items = repos.orders.listItems(best.order.orderId);
    const current = new Map(repos.restaurants.listItems(best.restaurant.restaurantId).map((i) => [i.menuItemId, i]));
    const mapped = [];
    const unavailable = [];
    const removed = [];
    for (const it of items) {
      const cur = current.get(it.menuItemId);
      if (!cur || cur.removed === 1) {
        removed.push(it.nameSnapshot);
        continue;
      }
      void menuItemView(cur);
      mapped.push({ menuItemId: cur.menuItemId, name: cur.name, quantity: it.quantity, unitPrice: fromMillimes(cur.priceMillimes), available: cur.available === 1 });
      if (cur.available !== 1) unavailable.push(cur.name);
    }
    return {
      restaurant: { restaurantId: best.restaurant.restaurantId, name: best.restaurant.name },
      items: mapped,
      unavailableItems: unavailable,
      removedItems: removed,
    };
  }

  function getToday(principal) {
    const customerId = principal.subjectId;
    const now = clock.now();
    const serviceDate = localDateString(now);
    const restaurants = customer.listMyRestaurants(customerId);
    const todays = repos.orders.listForCustomerOnDate(customerId, serviceDate);
    // Reuse order view shape (includes stop when present). Hide bagNumber is not in view; nothing to strip.
    const orderViews = todays.map((o) => orders.orderView(o));
    const moment = lunchMoment({ orders: orderViews, restaurants });
    // Make sure ENDED reason label is present from view.
    if (moment.code === 'ENDED' && !moment.reason) {
      const v = orderViews.find((o) => o.orderId === moment.orderId);
      if (v?.closure) { moment.reasonCode = v.closure.reasonCode; moment.reason = v.closure.reason; }
    }
    return {
      serverTime: now.toISOString(),
      serviceDate,
      moment,
      orders: orderViews,
      restaurants,
      usual: usualFor(customerId, restaurants),
    };
  }

  return { getToday };
}

module.exports = { createLunchClock };
