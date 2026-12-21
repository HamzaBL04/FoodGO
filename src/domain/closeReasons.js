'use strict';

const { AppError } = require('./errors');

/**
 * Reason codes for closing an order without delivering it (ADR-0008).
 * A short fixed list keeps reasons readable for the customer and countable
 * for the admin; "OTHER" plus the optional note covers the rest.
 */
const REJECT_REASONS = Object.freeze({
  SOLD_OUT: 'Sold out',
  KITCHEN_CLOSED: 'Kitchen closed',
  OUT_OF_AREA: 'Outside the delivery area',
  OTHER: 'Other reason',
});

const FAILED_DELIVERY_REASONS = Object.freeze({
  CUSTOMER_UNREACHABLE: 'Customer could not be reached',
  NOT_AT_WORKPLACE: 'Customer not at the workplace',
  ACCESS_REFUSED: 'Could not get into the building',
  OTHER: 'Other reason',
});

const CANCEL_REASONS = Object.freeze({ CUSTOMER_CANCELLED: 'Cancelled by the customer' });

const ALL = { ...REJECT_REASONS, ...FAILED_DELIVERY_REASONS, ...CANCEL_REASONS };

function reasonLabel(code) {
  return code ? ALL[code] || code : null;
}

/** Throws VAL-001 unless `code` is one of `allowed`'s keys. */
function assertReason(allowed, code) {
  if (!Object.prototype.hasOwnProperty.call(allowed, code)) {
    throw new AppError('VAL-001', `Unknown reason. Use one of: ${Object.keys(allowed).join(', ')}`);
  }
}

module.exports = { REJECT_REASONS, FAILED_DELIVERY_REASONS, CANCEL_REASONS, reasonLabel, assertReason };
