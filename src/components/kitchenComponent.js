'use strict';

const { evaluateDeadline } = require('../domain/deadline');
const { WEEKDAYS } = require('./forecastComponent');

/**
 * Kitchen Day (US-35): how many portions of each dish today's orders add up
 * to, beside today's forecast (FR-15, FR-31). Read only: it never changes an
 * order, so it needs no order state and no new business rule.
 */
function createKitchenComponent({ repos, clock, forecast, logger = console }) {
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
    };
  }

  return { getKitchenDay };
}

module.exports = { createKitchenComponent };
