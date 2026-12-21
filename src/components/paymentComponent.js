'use strict';

const { AppError } = require('../domain/errors');
const { newId } = require('../domain/ids');
const { paymentMethodsFor } = require('./presenters');

// REFUNDED and VOID were added by ADR-0008 for cancelled and rejected orders.
const PAYMENT_STATUS = Object.freeze({ PENDING: 'PENDING', PAID: 'PAID', REFUNDED: 'REFUNDED', VOID: 'VOID' });

/**
 * Payment Component: FR-25 to FR-28, BR-12, BR-13.
 * Strategy pattern (SDD §7.1.1). One strategy per method family; the order
 * path never branches on the method. A new provider is one adapter and one
 * registry entry.
 */
class CashOnDeliveryStrategy {
  constructor() {
    this.method = 'CASH_ON_DELIVERY';
  }

  /** Nothing is collected at checkout. */
  atCheckout() {
    return { status: PAYMENT_STATUS.PENDING, providerReference: null };
  }

  /**
   * At delivery the delivery person records whether cash was collected.
   * How cash is reconciled afterwards is UNRESOLVED (spec FR-26, Q-22).
   */
  atDelivery({ order, cashCollected }) {
    if (!cashCollected) return null;
    return { status: PAYMENT_STATUS.PAID, providerReference: `CASH-${order.orderId}` };
  }

  /** ADR-0008: a cancelled or rejected cash order had nothing collected, so it is void. */
  atCancellation() {
    return { status: PAYMENT_STATUS.VOID, providerReference: null };
  }
}

class EPaymentStrategy {
  constructor(adapter) {
    this.method = 'E_PAYMENT';
    this.adapter = adapter;
  }

  /** Captured through the provider adapter at checkout (BR-13). */
  atCheckout({ order }) {
    const result = this.adapter.capture({ orderId: order.orderId, amountMillimes: order.totalMillimes });
    return { status: PAYMENT_STATUS.PAID, providerReference: result.providerReference };
  }

  atDelivery() {
    return null;
  }

  /**
   * ADR-0008: a cancelled or rejected e-payment is refunded through the
   * adapter. Only the sandbox exists, so this records the refund; how a real
   * provider refunds (delay, fees) is UNRESOLVED (spec §19.7, refunds).
   */
  atCancellation({ order, payment }) {
    const result = this.adapter.refund({ orderId: order.orderId, providerReference: payment.providerReference, amountMillimes: payment.amountMillimes });
    return { status: PAYMENT_STATUS.REFUNDED, providerReference: result.providerReference };
  }
}

function createPaymentComponent({ repos, clock, paymentAdapter }) {
  const strategies = new Map([
    ['CASH_ON_DELIVERY', new CashOnDeliveryStrategy()],
    ['E_PAYMENT', new EPaymentStrategy(paymentAdapter)],
  ]);

  /** Resolves the strategy at runtime; no provider is hard-coded in callers. */
  function resolveStrategy(method) {
    const strategy = strategies.get(method);
    if (!strategy) throw new AppError('VAL-001', `Unsupported payment method ${method}`);
    return strategy;
  }

  /** FR-25 / FR-26: a method must be one the restaurant has enabled. */
  function assertMethodAvailable(restaurant, method) {
    if (!paymentMethodsFor(restaurant).includes(method)) {
      throw new AppError('VAL-001', 'This payment method is not available at this restaurant');
    }
  }

  /**
   * Inside T1: creates the order's first payment row (I-3) and applies the
   * checkout step of the strategy. Payment owns the status and writes the
   * order's projection in the same call (D-03). Returns the resulting status.
   */
  function recordAtCheckout(order) {
    const strategy = resolveStrategy(order.paymentMethod);
    const result = strategy.atCheckout({ order });
    const at = clock.now().toISOString();
    repos.orders.insertPaymentAndProject({
      paymentId: newId('pay'),
      orderId: order.orderId,
      method: order.paymentMethod,
      status: result.status,
      providerReference: result.providerReference,
      amountMillimes: order.totalMillimes,
      createdAt: at,
    });
    return result.status;
  }

  /**
   * Inside T3: applies the delivery step of the strategy. Payment owns the
   * status; the order's copy is a projection written in the same call (D-03).
   * Returns the new status, or null when nothing changed.
   */
  function recordAtDelivery(order, { cashCollected }) {
    const strategy = resolveStrategy(order.paymentMethod);
    const result = strategy.atDelivery({ order, cashCollected });
    if (!result) return null;
    const payment = repos.orders.findCurrentPayment(order.orderId);
    repos.orders.updatePaymentAndProject(payment, result.status, result.providerReference, clock.now().toISOString());
    return result.status;
  }

  /**
   * ADR-0008, inside the cancel / reject transaction: applies the strategy's
   * cancellation step and projects it onto the order (D-03). If the provider
   * refuses the refund, the caller's transaction rolls back and the order stays open.
   */
  function recordAtCancellation(order) {
    const strategy = resolveStrategy(order.paymentMethod);
    const payment = repos.orders.findCurrentPayment(order.orderId);
    const result = strategy.atCancellation({ order, payment });
    repos.orders.updatePaymentAndProject(payment, result.status, result.providerReference, clock.now().toISOString());
    return result.status;
  }

  return { resolveStrategy, assertMethodAvailable, recordAtCheckout, recordAtDelivery, recordAtCancellation, PAYMENT_STATUS };
}

module.exports = { createPaymentComponent, CashOnDeliveryStrategy, EPaymentStrategy, PAYMENT_STATUS };
