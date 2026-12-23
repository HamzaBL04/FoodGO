'use strict';

const { fromMillimes } = require('../domain/money');

/** View models shared by components: never expose hashes or internal flags. */

function menuItemView(item) {
  return {
    menuItemId: item.menuItemId,
    name: item.name,
    description: item.description,
    price: fromMillimes(item.priceMillimes),
    priceMillimes: item.priceMillimes,
    available: item.available === 1,
  };
}

function paymentMethodsFor(restaurant) {
  const methods = [];
  if (restaurant.cashOnDeliveryEnabled === 1) methods.push('CASH_ON_DELIVERY');
  if (restaurant.ePaymentEnabled === 1) methods.push('E_PAYMENT');
  return methods;
}

function restaurantSettingsView(r) {
  return {
    restaurantId: r.restaurantId,
    name: r.name,
    address: r.address,
    serviceZone: r.serviceZone,
    orderingDeadline: r.orderingDeadline,
    cashOnDeliveryEnabled: r.cashOnDeliveryEnabled === 1,
    ePaymentEnabled: r.ePaymentEnabled === 1,
    paymentMethods: paymentMethodsFor(r),
  };
}

/** Cash the courier must collect, in TND: 0 when the order is already paid (FR-26, FR-28). */
function amountToCollect(order) {
  return order.paymentMethod === 'CASH_ON_DELIVERY' && order.paymentStatus !== 'PAID' ? fromMillimes(order.totalMillimes) : 0;
}

/**
 * ADR-0010: the name printed on a bag label, "Omar B.". First name and one
 * initial only, because anyone in the building can read the label (BR-15).
 */
function labelName(fullName) {
  const [first, second] = fullName.trim().split(/\s+/);
  return second ? `${first} ${[...second][0].toUpperCase()}.` : first;
}

module.exports = { amountToCollect, labelName, menuItemView, paymentMethodsFor, restaurantSettingsView };
