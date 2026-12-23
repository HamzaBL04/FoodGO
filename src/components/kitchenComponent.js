'use strict';

const { evaluateDeadline } = require('../domain/deadline');
const { WEEKDAYS } = require('./forecastComponent');
const { ORDER_STATUS } = require('../domain/orderState');
const { zoneLabel } = require('../domain/serviceArea');
const { amountToCollect, labelName } = require('./presenters');

// Bags the restaurant still has: started, and not yet with the courier.
const IN_KITCHEN = [ORDER_STATUS.IN_PREPARATION, ORDER_STATUS.ASSIGNED];

/**
 * Kitchen Day (US-35): how many portions of each dish today's orders add up
 * to, beside today's forecast (FR-15, FR-31), and the bags to pack (US-40).
 * Read only: starting orders belongs to Order Management (constraint 5).
 */
function createKitchenComponent({ repos, clock, forecast, orders, logger = console }) {
  /** The cooking totals must survive a forecast problem: the forecast is only advice (ADR-0004). */
  function forecastFor(restaurantId, date) {
    try {
      return forecast.expectedOn(restaurantId, date);
    } catch (err) {
      logger.error('[kitchen] forecast failed, showing orders only', err.message);
      return { dishes: new Map(), note: 'The forecast is not available right now. The order counts are correct.' };
    }
  }

  /** Menu dishes plus any dish that was ordered today and then taken off the menu. */
  function dishesOfTheDay(restaurantId, date, expected) {
    const dishes = new Map(repos.restaurants.listItems(restaurantId).map((i) => [i.menuItemId, {
      menuItemId: i.menuItemId, name: i.name, available: i.available === 1, ordered: 0, forecast: expected.get(i.menuItemId) || null,
    }]));
    for (const t of repos.orders.kitchenTotals(restaurantId, date)) {
      const onMenu = dishes.get(t.menuItemId);
      if (onMenu) onMenu.ordered = t.quantity;
      else dishes.set(t.menuItemId, { menuItemId: t.menuItemId, name: t.name, available: false, ordered: t.quantity, forecast: null });
    }
    return [...dishes.values()].sort((a, b) => b.ordered - a.ordered || a.name.localeCompare(b.name));
  }

  function getKitchenDay(restaurantId) {
    const restaurant = repos.restaurants.findById(restaurantId);
    // Always today, even after the deadline: that is when the kitchen cooks.
    // (The Prep forecast tab moves on to the next day at that moment.)
    const { serviceDate, open, minutesLeft } = evaluateDeadline(clock.now(), restaurant.orderingDeadline);
    const expected = forecastFor(restaurantId, serviceDate);
    const dishes = dishesOfTheDay(restaurantId, serviceDate, expected.dishes);
    const startAll = orders.startAllGate(restaurantId);
    return {
      serviceDate,
      weekday: WEEKDAYS[new Date(`${serviceDate}T12:00:00`).getDay()],
      orderingDeadline: restaurant.orderingDeadline,
      orderingOpen: open,
      minutesLeft: open ? minutesLeft : 0,
      suggestedView: open ? 'plan' : 'cook',
      totals: {
        orders: repos.orders.countCooked(restaurantId, serviceDate),
        ordered: dishes.reduce((s, d) => s + d.ordered, 0),
        expected: expected.dishes.size ? dishes.reduce((s, d) => s + (d.forecast ? d.forecast.expected : 0), 0) : null,
      },
      dishes,
      forecastNote: expected.note,
      startAll: {
        waiting: startAll.waiting.length, allowed: startAll.allowed, from: startAll.from.toISOString(), minutesLeft: startAll.minutesLeft,
      },
    };
  }

  /**
   * US-40 / ADR-0010: the bags still in the restaurant, grouped by workplace,
   * with exactly what a label may show. The phone number and the full name are
   * left out here, on the server, so no page can print them by mistake (BR-15).
   */
  function getBags(restaurantId) {
    const { serviceDate } = evaluateDeadline(clock.now(), repos.restaurants.findById(restaurantId).orderingDeadline);
    const today = repos.orders.listForRestaurant(restaurantId, serviceDate);
    const bags = today.filter((o) => IN_KITCHEN.includes(o.status)).sort((a, b) => a.bagNumber - b.bagNumber);
    const items = repos.orders.listItemsForOrders(bags.map((o) => o.orderId));
    const workplaces = new Map();
    for (const o of bags) {
      if (!workplaces.has(o.organizationId)) {
        workplaces.set(o.organizationId, { organizationId: o.organizationId, name: o.organizationName, zone: zoneLabel(o.organizationZone), bags: [] });
      }
      workplaces.get(o.organizationId).bags.push({
        orderId: o.orderId,
        bagNumber: o.bagNumber,
        customerName: labelName(o.customerName),
        status: o.status,
        assignable: o.status === ORDER_STATUS.IN_PREPARATION,
        items: (items.get(o.orderId) || []).map((i) => ({ name: i.nameSnapshot, quantity: i.quantity })),
        cashToCollect: amountToCollect(o),
      });
    }
    return {
      serviceDate,
      workplaces: [...workplaces.values()].sort((a, b) => a.name.localeCompare(b.name)),
      waiting: today.filter((o) => o.status === ORDER_STATUS.SUBMITTED).length,
    };
  }

  return { getKitchenDay, getBags };
}

module.exports = { createKitchenComponent };
