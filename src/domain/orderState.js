'use strict';

const { AppError } = require('./errors');

/**
 * State pattern for the order lifecycle (SDD §7.1.4, D-05, D-09): BR-14,
 * the order status is maintained throughout the lifecycle.
 *
 * The happy path is PROPOSED: the specification names no states. The three
 * end states CANCELLED, REJECTED and DELIVERY_FAILED were decided on 21 Dec
 * 2026 (ADR-0008, answering the spec's open questions on cancellation,
 * restaurant rejection and part of failed-delivery handling, §19.7). What
 * happens after a failed delivery (re-delivery, refund) is still UNRESOLVED.
 *
 *   SUBMITTED -> IN_PREPARATION -> ASSIGNED -> OUT_FOR_DELIVERY -> DELIVERED
 *        \__________________________/                    \
 *        (a restaurant may assign straight from SUBMITTED)  -> DELIVERY_FAILED
 *   SUBMITTED -> CANCELLED              (customer, before the deadline)
 *   SUBMITTED | IN_PREPARATION -> REJECTED   (restaurant, before assignment)
 */
const ORDER_STATUS = Object.freeze({
  SUBMITTED: 'SUBMITTED',
  IN_PREPARATION: 'IN_PREPARATION',
  ASSIGNED: 'ASSIGNED',
  OUT_FOR_DELIVERY: 'OUT_FOR_DELIVERY',
  DELIVERED: 'DELIVERED',
  CANCELLED: 'CANCELLED',
  REJECTED: 'REJECTED',
  DELIVERY_FAILED: 'DELIVERY_FAILED',
});

const hasAssignment = (ctx) => Boolean(ctx.assignment);
const assignmentStarted = (ctx) => Boolean(ctx.assignment) && ctx.assignment.status === 'STARTED';
const confirmedByAssignee = (ctx) =>
  Boolean(ctx.assignment) && ctx.actor && ctx.actor.role === 'DELIVERY' && ctx.actor.subjectId === ctx.assignment.deliveryPersonId;

// ADR-0008: the customer cancels their own order while the order's deadline
// (its snapshot, D-04) has not passed. The caller computes deadlineOpen with
// the server clock; the browser's time is never trusted.
const customerBeforeDeadline = (ctx) => Boolean(ctx.actor) && ctx.actor.role === 'CUSTOMER' && ctx.deadlineOpen === true;
// ADR-0008: only the restaurant's staff reject, and they must give a reason.
const staffWithReason = (ctx) => Boolean(ctx.actor) && ctx.actor.role === 'STAFF' && Boolean(ctx.reasonCode);
// ADR-0008: only the assigned courier can record a failed delivery, with a reason.
const failedByAssignee = (ctx) => confirmedByAssignee(ctx) && Boolean(ctx.reasonCode);

const STATES = {
  SUBMITTED: {
    label: 'Order received',
    next: {
      IN_PREPARATION: null,
      ASSIGNED: { check: hasAssignment, rule: 'BR-10' },
      CANCELLED: { check: customerBeforeDeadline, rule: 'ADR-0008 (cancel before the deadline)' },
      REJECTED: { check: staffWithReason, rule: 'ADR-0008 (reject with a reason)' },
    },
  },
  IN_PREPARATION: {
    label: 'Being prepared',
    next: {
      ASSIGNED: { check: hasAssignment, rule: 'BR-10' },
      REJECTED: { check: staffWithReason, rule: 'ADR-0008 (reject with a reason)' },
    },
  },
  ASSIGNED: {
    label: 'Delivery person assigned',
    // I-9 / BR-10: dispatch requires an assignment that the assignee started.
    next: { OUT_FOR_DELIVERY: { check: assignmentStarted, rule: 'BR-10' } },
  },
  OUT_FOR_DELIVERY: {
    label: 'On the way',
    // BR-11: only the assigned delivery person can confirm delivery.
    next: {
      DELIVERED: { check: confirmedByAssignee, rule: 'BR-11' },
      DELIVERY_FAILED: { check: failedByAssignee, rule: 'ADR-0008 (failed delivery by the assignee)' },
    },
  },
  DELIVERED: { label: 'Delivered', next: {} },
  // End states (ADR-0008). Nothing leaves them.
  CANCELLED: { label: 'Cancelled', next: {}, closed: true },
  REJECTED: { label: 'Rejected by the restaurant', next: {}, closed: true },
  DELIVERY_FAILED: { label: 'Delivery failed', next: {}, closed: true },
};

function canTransition(from, to) {
  return Boolean(STATES[from]) && Object.prototype.hasOwnProperty.call(STATES[from].next, to);
}

/**
 * Validates a transition and its guard. Returns the target status.
 * @param {string} from current status
 * @param {string} to target status
 * @param {{assignment?: object, actor?: object}} ctx guard context
 */
function transition(from, to, ctx = {}) {
  if (!canTransition(from, to)) {
    throw new AppError('DEL-001', `An order cannot go from ${from} to ${to}`);
  }
  const guard = STATES[from].next[to];
  if (guard && !guard.check(ctx)) {
    throw new AppError('DEL-001', `Transition ${from} -> ${to} refused by ${guard.rule}`);
  }
  return to;
}

function labelOf(status) {
  return STATES[status] ? STATES[status].label : status;
}

function allowedNext(status) {
  return STATES[status] ? Object.keys(STATES[status].next) : [];
}

/** True for the ADR-0008 end states that close an order without delivering it. */
function isClosed(status) {
  return Boolean(STATES[status] && STATES[status].closed);
}

/**
 * Orders that never left the kitchen (cancelled or rejected). The forecast
 * leaves them out: they were never cooked. A failed delivery was cooked, so it counts.
 */
const NOT_COOKED = Object.freeze([ORDER_STATUS.CANCELLED, ORDER_STATUS.REJECTED]);

module.exports = { ORDER_STATUS, transition, canTransition, labelOf, allowedNext, isClosed, NOT_COOKED };
