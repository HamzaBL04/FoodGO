'use strict';

const { AppError } = require('../domain/errors');
const { newId } = require('../domain/ids');
const { fromMillimes } = require('../domain/money');
const { ORDER_STATUS, labelOf } = require('../domain/orderState');
const { zoneLabel } = require('../domain/serviceArea');
const { EVENTS } = require('./notificationComponent');
const { FAILED_DELIVERY_REASONS, assertReason } = require('../domain/closeReasons');
const { createAuditor } = require('./audit');
const { amountToCollect } = require('./presenters');

// FAILED added by ADR-0008: the assignee could not deliver.
const ASSIGNMENT_STATUS = Object.freeze({ ASSIGNED: 'ASSIGNED', STARTED: 'STARTED', COMPLETED: 'COMPLETED', FAILED: 'FAILED' });

/**
 * Delivery Management component (SDD §2.3). Assigns an order to a person the
 * restaurant already employs and records that journey. It does not employ,
 * dispatch-as-employer or equip anyone (constraint 8, BR-06, BR-07).
 * Order status changes are delegated to Order Management (constraint 5).
 */
function createDeliveryManagement({ repos, clock, orders, payments, notifications }) {
  const nowIso = () => clock.now().toISOString();

  const writeAudit = createAuditor({ repos, clock });
  const audit = (principal, restaurantId, action, entityId, detail) =>
    writeAudit(principal, { restaurantId, action, entity: 'delivery_assignment', entityId, detail: detail || null });

  function publish(type, order, assignment, extra = {}) {
    notifications.publish(type, {
      orderId: order.orderId,
      restaurantId: order.restaurantId,
      customerId: order.customerId,
      deliveryPersonId: assignment.deliveryPersonId,
      ...extra,
    });
  }

  // ADR-0011 / US-43: when a stop becomes done, notify next-stop customers to refresh.
  function publishNextStopReady(assignment) {
    if (!assignment.runId) return;
    const assignments = repos.orders.listAssignmentsForRun(assignment.restaurantId, assignment.runId);
    const byStop = new Map();
    for (const a of assignments) {
      if (!byStop.has(a.stopNumber)) byStop.set(a.stopNumber, []);
      byStop.get(a.stopNumber).push(a);
    }
    const ordered = [...byStop.entries()].sort((a,b)=>a[0]-b[0]);
    const myStop = ordered.find(([n]) => n === assignment.stopNumber);
    if (!myStop) return;
    const myDone = myStop[1].every((b) => b.status === 'COMPLETED' || b.status === 'FAILED');
    if (!myDone) return;
    const next = ordered.find(([n, bags]) => n > assignment.stopNumber && !bags.every((b) => b.status === 'COMPLETED' || b.status === 'FAILED'));
    if (!next) return;
    for (const bag of next[1]) {
      notifications.publish(EVENTS.DELIVERY_STATUS_CHANGED, {
        orderId: bag.orderId,
        restaurantId: bag.restaurantId,
        customerId: bag.customerId,
        deliveryPersonId: bag.deliveryPersonId,
        runId: assignment.runId,
        stopNumber: next[0],
        reason: 'NEXT_STOP_READY',
      });
    }
  }

  function assertAssignablePerson(restaurantId, deliveryPersonId) {
    const person = repos.accounts.findDeliveryPerson(restaurantId, deliveryPersonId);
    if (!person || person.status !== 'ACTIVE') {
      throw new AppError('DEL-001', 'This delivery person does not work for your restaurant');
    }
    return person;
  }

  /**
   * Shared assignment write (US-33/US-41). MUST be called inside a unitOfWork.
   * No events published here.
   */
  function assignOneInTx({ principal, restaurantId, order, deliveryPersonId, runId = null, stopNumber = null }) {
    assertAssignablePerson(restaurantId, deliveryPersonId);
    if (repos.orders.findAssignmentForOrder(order.orderId)) {
      throw new AppError('DEL-001', `This order is already assigned: ${order.orderId}`);
    }
    const assignmentId = newId('asg');
    repos.orders.insertAssignment({ assignmentId, orderId: order.orderId, deliveryPersonId, restaurantId, assignedAt: nowIso() });
    if (runId) repos.orders.attachAssignmentToRun({ restaurantId, assignmentId, runId, stopNumber });
    orders.markAssigned(order);
    audit(principal, restaurantId, 'DELIVERY_ASSIGNED', assignmentId, { orderId: order.orderId, deliveryPersonId, runId });
    return assignmentId;
  }

  /**
   * Shared start write (US-33/US-42). MUST be called inside a unitOfWork.
   * No events published here.
   */
  function startOneInTx({ principal, assignment, order }) {
    if (assignment.status !== ASSIGNMENT_STATUS.ASSIGNED) throw new AppError('DEL-001', 'This delivery has already started');
    repos.orders.updateAssignment({ assignmentId: assignment.assignmentId, restaurantId: assignment.restaurantId, status: ASSIGNMENT_STATUS.STARTED, startedAt: nowIso() });
    orders.dispatch(order);
    audit(principal, assignment.restaurantId, 'DELIVERY_STARTED', assignment.assignmentId, { orderId: order.orderId });
  }

  /**
   * UC-02 step 1 / FR-19 - transaction T2: verify the person belongs to the
   * order's restaurant (I-8), persist the assignment, then move the order to
   * ASSIGNED. The assignment exists before anything can be dispatched (BR-10).
   */
  function assignOrder(principal, restaurantId, orderId, deliveryPersonId) {
    const order = orders.restaurantOrderOrThrow(restaurantId, orderId);
    assertAssignablePerson(restaurantId, deliveryPersonId);
    if (repos.orders.findAssignmentForOrder(orderId)) {
      throw new AppError('DEL-001', 'This order is already assigned');
    }
    repos.unitOfWork(() => {
      assignOneInTx({ principal, restaurantId, order, deliveryPersonId });
    });
    const assignment = repos.orders.findAssignmentForOrder(orderId);
    publish(EVENTS.DELIVERY_ASSIGNED, order, assignment, { status: ORDER_STATUS.ASSIGNED });
    publish(EVENTS.ORDER_STATUS_CHANGED, order, assignment, { status: ORDER_STATUS.ASSIGNED });
    return orders.getRestaurantOrder(restaurantId, orderId);
  }

  /** FR-20 / BR-08: the query itself is scoped to this person. */
  function listMyAssignments(principal) {
    return repos.orders.listAssignmentsForPerson(principal.restaurantId, principal.subjectId).map((a) => ({
      assignmentId: a.assignmentId,
      orderId: a.orderId,
      bagNumber: a.bagNumber,
      runId: a.runId || null,
      stopNumber: a.stopNumber || null,
      status: a.status,
      orderStatus: a.orderStatus,
      orderStatusLabel: labelOf(a.orderStatus),
      customerName: a.customerName,
      destination: a.organizationName,
      destinationZone: zoneLabel(a.organizationZone),
      total: fromMillimes(a.totalMillimes),
      paymentMethod: a.paymentMethod,
      paymentStatus: a.paymentStatus,
      assignedAt: a.assignedAt,
      completedAt: a.completedAt,
    }));
  }

  function ownAssignmentOrThrow(principal, assignmentId) {
    const a = repos.orders.findAssignmentForPerson(principal.restaurantId, principal.subjectId, assignmentId);
    if (!a) throw new AppError('NOT-FOUND', 'Assignment not found');
    return a;
  }

  function orderForAssignment(assignment) {
    return repos.orders.findForRestaurant(assignment.restaurantId, assignment.orderId);
  }

  /**
   * FR-21 / BR-15: exactly the information needed to complete this delivery.
   * The delivery location representation is UNRESOLVED (Q-02); the customer's
   * registered workplace and its zone (FR-32) are shown as the destination (PROPOSED).
   */
  function getAssignmentDetail(principal, assignmentId) {
    const a = ownAssignmentOrThrow(principal, assignmentId);
    const order = orderForAssignment(a);
    const c = repos.customers.findCustomer(order.customerId);
    const restaurant = repos.restaurants.findById(a.restaurantId);
    const view = orders.orderView(order, { assignment: null });
    return {
      assignmentId: a.assignmentId,
      status: a.status,
      assignedAt: a.assignedAt,
      startedAt: a.startedAt,
      completedAt: a.completedAt,
      order: { orderId: view.orderId, bagNumber: order.bagNumber, status: view.status, statusLabel: view.statusLabel, items: view.items, total: view.total, closure: view.closure },
      pickup: { restaurantName: restaurant.name, address: restaurant.address, zone: zoneLabel(restaurant.serviceZone) },
      customer: { fullName: c.fullName, phoneNumber: c.phoneNumber, destination: c.organizationName, destinationZone: zoneLabel(c.organizationZone) },
      payment: {
        method: order.paymentMethod,
        status: order.paymentStatus,
        amountToCollect: amountToCollect(order),
      },
    };
  }

  /** UC-02 / FR-22: the assignee starts the delivery; the order is dispatched. */
  function startDelivery(principal, assignmentId) {
    const a = ownAssignmentOrThrow(principal, assignmentId);
    if (a.runId) throw new AppError('DEL-001', 'This order is part of a Noon Run. Start the run instead');
    if (a.status !== ASSIGNMENT_STATUS.ASSIGNED) throw new AppError('DEL-001', 'This delivery has already started');
    const order = orderForAssignment(a);
    repos.unitOfWork(() => {
      startOneInTx({ principal, assignment: a, order });
    });
    publish(EVENTS.DELIVERY_STATUS_CHANGED, order, a, { status: ORDER_STATUS.OUT_FOR_DELIVERY });
    publish(EVENTS.ORDER_STATUS_CHANGED, order, a, { status: ORDER_STATUS.OUT_FOR_DELIVERY });
    return getAssignmentDetail(principal, assignmentId);
  }

  /**
   * UC-02 / UC-03 / FR-23 / FR-28 / BR-11 — transaction T3: verify the confirming
   * person owns the assignment, complete it, transition the order and apply
   * the payment strategy's delivery step, all or nothing.
   */
  function confirmDelivery(principal, assignmentId, { cashCollected } = {}) {
    const a = ownAssignmentOrThrow(principal, assignmentId);
    if (a.status !== ASSIGNMENT_STATUS.STARTED) throw new AppError('DEL-001', 'Start the delivery before confirming it');
    const order = orderForAssignment(a);
    let paymentStatus = null;
    repos.unitOfWork(() => {
      // US-33: loads assignment itself; BR-11 requires the assigned courier.
      orders.markDelivered(order, { actor: principal });
      repos.orders.updateAssignment({ assignmentId, restaurantId: a.restaurantId, status: ASSIGNMENT_STATUS.COMPLETED, completedAt: nowIso() });
      paymentStatus = payments.recordAtDelivery(order, { cashCollected: cashCollected === true });
      audit(principal, a.restaurantId, 'DELIVERY_CONFIRMED', assignmentId, { cashCollected: cashCollected === true });
    });
    publish(EVENTS.DELIVERY_STATUS_CHANGED, order, a, { status: ORDER_STATUS.DELIVERED });
    publish(EVENTS.ORDER_STATUS_CHANGED, order, a, { status: ORDER_STATUS.DELIVERED });
    if (paymentStatus) publish(EVENTS.PAYMENT_STATUS_CHANGED, order, a, { status: ORDER_STATUS.DELIVERED, paymentStatus });
    publishNextStopReady(a);
    return getAssignmentDetail(principal, assignmentId);
  }

  /**
   * ADR-0008 / US-20: the assignee records that the delivery failed, with a
   * reason. The order ends in DELIVERY_FAILED and the admin sees it on the
   * monitor. Payment is left as it is: no cash was collected, and what happens
   * to an e-payment after a failed delivery is UNRESOLVED (ADR-0008, still open).
   */
  function failDelivery(principal, assignmentId, { reasonCode, note } = {}) {
    assertReason(FAILED_DELIVERY_REASONS, reasonCode);
    const a = ownAssignmentOrThrow(principal, assignmentId);
    if (a.status !== ASSIGNMENT_STATUS.STARTED) throw new AppError('DEL-001', 'Only a delivery that is on its way can be marked as failed');
    const order = orderForAssignment(a);
    repos.unitOfWork(() => {
      // US-33: loads assignment itself; ADR-0008 requires assignee + reason.
      orders.markDeliveryFailed(order, { actor: principal, reasonCode, note });
      repos.orders.updateAssignment({ assignmentId, restaurantId: a.restaurantId, status: ASSIGNMENT_STATUS.FAILED, completedAt: nowIso() });
      audit(principal, a.restaurantId, 'DELIVERY_FAILED', assignmentId, { orderId: a.orderId, reasonCode });
    });
    publish(EVENTS.DELIVERY_STATUS_CHANGED, order, a, { status: ORDER_STATUS.DELIVERY_FAILED });
    publish(EVENTS.ORDER_STATUS_CHANGED, order, a, { status: ORDER_STATUS.DELIVERY_FAILED });
    publishNextStopReady(a);
    return getAssignmentDetail(principal, assignmentId);
  }

  return { assignOrder, listMyAssignments, getAssignmentDetail, startDelivery, confirmDelivery, failDelivery, assignOneInTx, startOneInTx, publish, ownAssignmentOrThrow, orderForAssignment, ASSIGNMENT_STATUS };
}

module.exports = { createDeliveryManagement, ASSIGNMENT_STATUS };
