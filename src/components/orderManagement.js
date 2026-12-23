'use strict';

const { AppError } = require('../domain/errors');
const { newId, newOrderId } = require('../domain/ids');
const { fromMillimes } = require('../domain/money');
const { evaluateDeadline, localDateString } = require('../domain/deadline');
const { assertInServiceArea, zoneLabel } = require('../domain/serviceArea');
const { assertCoordinates, hasCoordinates } = require('../domain/geo');
const { ORDER_STATUS, transition, labelOf, allowedNext } = require('../domain/orderState');
const { REJECT_REASONS, reasonLabel, assertReason } = require('../domain/closeReasons');
const { EVENTS } = require('./notificationComponent');
const { createAuditor } = require('./audit');

/**
 * Order Management component (SDD §2.3). The only component permitted to
 * create an Order or change its status (constraint 5).
 */
function createOrderManagement({ repos, clock, customer, payments, notifications }) {
  const nowIso = () => clock.now().toISOString();
  const audit = createAuditor({ repos, clock });

  // ---- views -------------------------------------------------------------

  /** ADR-0008: the order's own deadline (its snapshot, D-04) has not passed yet. */
  function beforeOwnDeadline(order) {
    return clock.now().getTime() < new Date(order.deadlineSnapshot).getTime();
  }

  function closureView(order) {
    if (!order.closedAt) return null;
    return {
      reasonCode: order.closedReasonCode,
      reason: reasonLabel(order.closedReasonCode),
      note: order.closedReasonNote || null,
      closedAt: order.closedAt,
    };
  }

  function deliveryView(assignment) {
    if (!assignment) return null;
    return {
      assignmentId: assignment.assignmentId,
      status: assignment.status,
      deliveryPersonName: assignment.deliveryPersonName,
      assignedAt: assignment.assignedAt,
      startedAt: assignment.startedAt,
      completedAt: assignment.completedAt,
    };
  }

  function orderView(order, { items, assignment, stop } = {}) {
    const lines = (items || repos.orders.listItems(order.orderId)).map((i) => ({
      menuItemId: i.menuItemId,
      name: i.nameSnapshot,
      quantity: i.quantity,
      unitPrice: fromMillimes(i.unitPriceMillimes),
      lineTotal: fromMillimes(i.quantity * i.unitPriceMillimes), // derived, not stored (§4.3)
    }));
    const stopInfo = stop === undefined ? repos.orders.findRunStopInfoForOrder(order.orderId) : stop;
    return {
      orderId: order.orderId,
      restaurantId: order.restaurantId,
      restaurantName: order.restaurantName,
      status: order.status,
      statusLabel: labelOf(order.status),
      total: fromMillimes(order.totalMillimes),
      totalMillimes: order.totalMillimes,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      createdAt: order.createdAt,
      serviceDate: order.serviceDate,
      deadlineSnapshot: order.deadlineSnapshot,
      // ADR-0008: the customer may cancel while this is true; the server re-checks on cancel.
      cancellable: order.status === ORDER_STATUS.SUBMITTED && beforeOwnDeadline(order),
      closure: closureView(order),
      stop: stopInfo ? { number: stopInfo.stopNumber, total: stopInfo.totalStops } : null,
      items: lines,
      delivery: deliveryView(assignment === undefined ? repos.orders.findAssignmentForOrder(order.orderId) : assignment),
    };
  }

  // ---- submission: T1 (SDD §4.4, UC-01) ----------------------------------

  /** Merges repeated items and checks each against the restaurant's menu. */
  function buildLines(restaurantId, requestedItems) {
    const merged = new Map();
    for (const { menuItemId, quantity } of requestedItems) {
      merged.set(menuItemId, (merged.get(menuItemId) || 0) + quantity);
    }
    return [...merged.entries()].map(([menuItemId, quantity]) => {
      // FR-10: quantities per item are bounded.
      if (quantity > 50) throw new AppError('VAL-001', 'At most 50 of one item per order');
      // I-5: the item must belong to the same restaurant as the order.
      const item = repos.restaurants.findItem(restaurantId, menuItemId);
      if (!item || item.removed === 1) throw new AppError('VAL-001', 'An item is not on this restaurant\'s menu');
      // BR-02: availability is read inside the transaction, not cached.
      if (item.available !== 1) throw new AppError('ORDER-002', `${item.name} is currently unavailable`);
      return { item, quantity };
    });
  }

  /**
   * UC-01 / FR-09–FR-15: submit a morning pre-order.
   * Verify membership, read deadline, read availability, write order + items +
   * payment row + deadline snapshot — all or nothing (T1).
   */
  function submitOrder(principal, { restaurantId, items, paymentMethod, destinationLocation }, { idempotencyKey } = {}) {
    const customerId = principal.subjectId;
    if (idempotencyKey) {
      const existing = repos.orders.findOrderIdByRequest(customerId, idempotencyKey);
      if (existing) return { order: getOwnOrder(principal, existing), replayed: true };
    }

    const result = repos.unitOfWork(() => {
      customer.assertMembership(customerId, restaurantId); // BR-04, BR-16
      const restaurant = repos.restaurants.findById(restaurantId);
      if (!restaurant || restaurant.status !== 'ACTIVE') throw new AppError('ORDER-003', 'Restaurant is not taking orders');
      // FR-32 / BR-17: only Lac 3 / Zone Industrielle Le Kram (ADR-0007).
      const workplace = repos.customers.findCustomer(customerId);
      assertInServiceArea({ restaurantZone: restaurant.serviceZone, workplaceZone: workplace.organizationZone });
      // ADR-0009: snapshot the delivery destination (D-04). The customer may
      // share their device location at checkout; otherwise the workplace
      // coordinates are used. A coordinate outside the service area is refused.
      const destination = destinationLocation
        ? { ...assertCoordinates(destinationLocation.latitude, destinationLocation.longitude), source: 'CUSTOMER_DEVICE' }
        : hasCoordinates({ lat: workplace.latitude, lng: workplace.longitude })
          ? { lat: workplace.latitude, lng: workplace.longitude, source: 'WORKPLACE' }
          : { lat: null, lng: null, source: null };

      const now = clock.now();
      const gate = evaluateDeadline(now, restaurant.orderingDeadline); // BR-01
      if (!gate.open) {
        throw new AppError('ORDER-001', `Ordering for today closed at ${restaurant.orderingDeadline}`);
      }
      payments.assertMethodAvailable(restaurant, paymentMethod); // FR-25, FR-26

      const lines = buildLines(restaurantId, items);
      const totalMillimes = lines.reduce((sum, l) => sum + l.quantity * l.item.priceMillimes, 0); // FR-11, I-4
      const order = {
        orderId: newOrderId(), // FR-14
        customerId,
        restaurantId,
        status: ORDER_STATUS.SUBMITTED,
        totalMillimes,
        paymentMethod,
        paymentStatus: 'PENDING',
        createdAt: now.toISOString(),
        serviceDate: gate.serviceDate,
        deadlineSnapshot: gate.deadline.toISOString(), // D-04
        clientRequestId: idempotencyKey || null,
        destinationLat: destination.lat,
        destinationLng: destination.lng,
        destinationSource: destination.source,
      };
      repos.orders.insertOrder(order);
      for (const { item, quantity } of lines) {
        repos.orders.insertOrderItem({
          orderItemId: newId('oi'),
          orderId: order.orderId,
          menuItemId: item.menuItemId,
          nameSnapshot: item.name,
          quantity,
          unitPriceMillimes: item.priceMillimes, // D-02 snapshot
        });
      }
      // I-3: the payment row is created in the same transaction, and only the
      // Payment component writes the status (D-03). For e-payment the capture
      // happens here: if it fails, the whole order rolls back.
      payments.recordAtCheckout(order);
      audit(principal, { restaurantId, action: 'ORDER_SUBMITTED', entity: 'orders', entityId: order.orderId });
      return order;
    });

    // D-08: events are raised after commit, never inside the transaction.
    const view = getOwnOrder(principal, result.orderId);
    const base = { orderId: view.orderId, restaurantId, customerId, status: view.status, total: view.total };
    notifications.publish(EVENTS.ORDER_SUBMITTED, base);
    notifications.publish(EVENTS.ORDER_CONFIRMED, base);
    return { order: view, replayed: false };
  }

  // ---- reads: three disjoint scopes (SDD §5.2.1) ---------------------------

  function getOwnOrder(principal, orderId) {
    const order = repos.orders.findForCustomer(principal.subjectId, orderId);
    if (!order) throw new AppError('NOT-FOUND', 'Order not found');
    return orderView(order);
  }

  /**
   * Builds views for many orders with batch queries instead of per-order queries.
   */
  function orderViews(orders) {
    const ids = orders.map((o) => o.orderId);
    const items = repos.orders.listItemsForOrders(ids);
    const assignments = repos.orders.listAssignmentsForOrders(ids);
    const stopInfo = repos.orders.listRunStopInfoForOrders(ids);
    return orders.map((o) => orderView(o, { items: items.get(o.orderId) || [], assignment: assignments.get(o.orderId) || null, stop: stopInfo.get(o.orderId) || null }));
  }

  function listOwnOrders(principal) {
    return orderViews(repos.orders.listForCustomer(principal.subjectId));
  }

  function queueEntry(o, view) {
    return {
      ...view,
      customer: {
        customerId: o.customerId,
        fullName: o.customerName,
        phoneNumber: o.customerPhone,
        organizationName: o.organizationName,
        organizationZone: zoneLabel(o.organizationZone),
        eligible: o.customerEligible === 1,
      },
      bagNumber: o.bagNumber, // ADR-0010: null until the kitchen starts the order
      allowedNext: allowedNext(o.status),
    };
  }

  /** FR-15 / FR-16: the restaurant's queue for a service day, with verification info. */
  function listRestaurantOrders(restaurantId, serviceDate) {
    const date = serviceDate || localDateString(clock.now());
    const orders = repos.orders.listForRestaurant(restaurantId, date);
    const views = orderViews(orders);
    return orders.map((o, i) => queueEntry(o, views[i]));
  }

  /** One queue entry, without loading the whole day's board. */
  function getRestaurantOrder(restaurantId, orderId) {
    const o = repos.orders.findQueueEntry(restaurantId, orderId);
    if (!o) throw new AppError('NOT-FOUND', 'Order not found');
    return queueEntry(o, orderView(o));
  }

  function restaurantOrderOrThrow(restaurantId, orderId) {
    const order = repos.orders.findForRestaurant(restaurantId, orderId);
    if (!order) throw new AppError('NOT-FOUND', 'Order not found');
    return order;
  }

  // ---- transitions ---------------------------------------------------------

  /**
   * D-09: every status change funnels through here and the State pattern.
   * Private (US-33): callers use intention-revealing methods that load the
   * assignment themselves so guards (BR-10, BR-11) don't trust caller context.
   * Must be called inside a unit of work by the caller when combined with other writes.
   */
  function applyTransition(order, target, guardCtx) {
    const next = transition(order.status, target, guardCtx);
    repos.orders.updateStatus(order.restaurantId, order.orderId, next, nowIso());
    // ADR-0010: a bag number exists from the moment the kitchen owns the order.
    // ASSIGNED is included because staff may assign without "Start preparing".
    if (next === ORDER_STATUS.IN_PREPARATION || next === ORDER_STATUS.ASSIGNED) {
      repos.orders.giveBagNumber(order.restaurantId, order.orderId);
    }
    return next;
  }

  function publishStatus(order, status) {
    notifications.publish(EVENTS.ORDER_STATUS_CHANGED, {
      orderId: order.orderId, restaurantId: order.restaurantId, customerId: order.customerId, status,
    });
  }

  /** US-33 / BR-10: marks an order ASSIGNED after loading its assignment. */
  function markAssigned(order) {
    const assignment = repos.orders.findAssignmentForOrder(order.orderId);
    return applyTransition(order, ORDER_STATUS.ASSIGNED, { assignment });
  }

  /** US-33 / BR-10: dispatches an order; requires the loaded assignment to be STARTED. */
  function dispatch(order) {
    const assignment = repos.orders.findAssignmentForOrder(order.orderId);
    return applyTransition(order, ORDER_STATUS.OUT_FOR_DELIVERY, { assignment });
  }

  /** US-33 / BR-11: marks delivered; only the assigned courier may confirm. */
  function markDelivered(order, { actor }) {
    const assignment = repos.orders.findAssignmentForOrder(order.orderId);
    return applyTransition(order, ORDER_STATUS.DELIVERED, { assignment, actor });
  }

  /** Restaurant accepts the order into preparation (Restaurant.acceptOrder). */
  function startPreparation(principal, restaurantId, orderId) {
    const order = restaurantOrderOrThrow(restaurantId, orderId);
    repos.unitOfWork(() => {
      applyTransition(order, ORDER_STATUS.IN_PREPARATION, {});
      audit(principal, { restaurantId, action: 'ORDER_IN_PREPARATION', entity: 'orders', entityId: orderId });
    });
    publishStatus(order, ORDER_STATUS.IN_PREPARATION);
    return getRestaurantOrder(restaurantId, orderId);
  }

  /**
   * ADR-0010: may staff start all of today's waiting orders at once, and if not
   * yet, when? Starting ends the customer's right to cancel, so ordering must be
   * closed and every waiting order must be past its own deadline (the snapshot,
   * D-04: staff may have moved the restaurant's deadline since).
   */
  function startAllGate(restaurantId) {
    const now = clock.now();
    const gate = evaluateDeadline(now, repos.restaurants.findById(restaurantId).orderingDeadline);
    const waiting = repos.orders.listForRestaurant(restaurantId, gate.serviceDate).filter((o) => o.status === ORDER_STATUS.SUBMITTED);
    const from = Math.max(gate.deadline.getTime(), ...waiting.map((o) => new Date(o.deadlineSnapshot).getTime()));
    const msLeft = from - now.getTime();
    return { waiting, from: new Date(from), allowed: msLeft <= 0, minutesLeft: Math.max(0, Math.floor(msLeft / 60000)) };
  }

  /**
   * ADR-0010 / US-39: starts every waiting order of today, all or none. Each one
   * goes through the same State pattern step as a single start. Orders for the
   * same workplace get neighbouring bag numbers. Pressing it twice is harmless:
   * the second time nothing is waiting.
   */
  function startAllPreparation(principal, restaurantId) {
    let started = [];
    repos.unitOfWork(() => {
      const { waiting, allowed } = startAllGate(restaurantId);
      if (!allowed) {
        throw new AppError('DEL-001', 'All orders can be started together only after the deadline, because customers can still cancel until then');
      }
      started = [...waiting].sort((a, b) => a.organizationName.localeCompare(b.organizationName) || a.createdAt.localeCompare(b.createdAt));
      for (const order of started) {
        applyTransition(order, ORDER_STATUS.IN_PREPARATION, {});
        audit(principal, { restaurantId, action: 'ORDER_IN_PREPARATION', entity: 'orders', entityId: order.orderId, detail: { startedTogether: started.length } });
      }
    });
    for (const order of started) publishStatus(order, ORDER_STATUS.IN_PREPARATION);
    return { started: started.length };
  }

  /**
   * ADR-0008: moves an order to an end state (CANCELLED, REJECTED,
   * DELIVERY_FAILED) through the State pattern and records the reason.
   * Private to orderManagement (US-33). Must run inside the caller's unit of work.
   */
  function applyClosingTransition(order, target, guardCtx, { reasonCode, note }) {
    const next = transition(order.status, target, { ...guardCtx, reasonCode });
    repos.orders.closeOrder({ restaurantId: order.restaurantId, orderId: order.orderId, status: next, reasonCode, note, at: nowIso() });
    return next;
  }

  /** US-33 / ADR-0008: marks delivery failed; only the assigned courier, with reason. */
  function markDeliveryFailed(order, { actor, reasonCode, note }) {
    const assignment = repos.orders.findAssignmentForOrder(order.orderId);
    return applyClosingTransition(order, ORDER_STATUS.DELIVERY_FAILED, { assignment, actor }, { reasonCode, note });
  }

  /**
   * ADR-0008 / US-29: the customer cancels their own order while it is still
   * SUBMITTED and its deadline has not passed. The payment is refunded (e-payment)
   * or voided (cash) in the same transaction; if the refund fails, nothing changes.
   */
  function cancelOrder(principal, orderId) {
    let order;
    repos.unitOfWork(() => {
      // Read inside the transaction so a restaurant acting at the same moment cannot be missed.
      order = repos.orders.findForCustomer(principal.subjectId, orderId);
      if (!order) throw new AppError('NOT-FOUND', 'Order not found');
      if (order.status === ORDER_STATUS.SUBMITTED && !beforeOwnDeadline(order)) {
        throw new AppError('ORDER-001', 'The ordering deadline has passed, so this order can no longer be cancelled');
      }
      if (order.status !== ORDER_STATUS.SUBMITTED) {
        throw new AppError('DEL-001', 'This order can no longer be cancelled: the restaurant has already started on it');
      }
      applyClosingTransition(order, ORDER_STATUS.CANCELLED, { actor: principal, deadlineOpen: true }, { reasonCode: 'CUSTOMER_CANCELLED' });
      payments.recordAtCancellation(order);
      audit(principal, { restaurantId: order.restaurantId, action: 'ORDER_CANCELLED', entity: 'orders', entityId: orderId });
    });
    publishStatus(order, ORDER_STATUS.CANCELLED);
    return getOwnOrder(principal, orderId);
  }

  /**
   * ADR-0008: the restaurant rejects an order before a delivery person is
   * assigned, with a reason the customer sees. Payment handled as for a cancel.
   */
  function rejectOrder(principal, restaurantId, orderId, { reasonCode, note }) {
    assertReason(REJECT_REASONS, reasonCode);
    repos.unitOfWork(() => {
      const order = restaurantOrderOrThrow(restaurantId, orderId);
      if (![ORDER_STATUS.SUBMITTED, ORDER_STATUS.IN_PREPARATION].includes(order.status)) {
        throw new AppError('DEL-001', 'Only an order that is not yet assigned to a delivery person can be rejected');
      }
      applyClosingTransition(order, ORDER_STATUS.REJECTED, { actor: principal }, { reasonCode, note });
      payments.recordAtCancellation(order);
      audit(principal, { restaurantId, action: 'ORDER_REJECTED', entity: 'orders', entityId: orderId, detail: { reasonCode } });
    });
    publishStatus(restaurantOrderOrThrow(restaurantId, orderId), ORDER_STATUS.REJECTED);
    return getRestaurantOrder(restaurantId, orderId);
  }

  return {
    submitOrder,
    cancelOrder,
    rejectOrder,
    getOwnOrder,
    listOwnOrders,
    listRestaurantOrders,
    getRestaurantOrder,
    restaurantOrderOrThrow,
    startPreparation,
    startAllGate,
    startAllPreparation,
    markAssigned,
    dispatch,
    markDelivered,
    markDeliveryFailed,
    publishStatus,
    orderView,
  };
}

module.exports = { createOrderManagement };
