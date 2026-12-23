'use strict';

const { AppError } = require('../domain/errors');
const { newId } = require('../domain/ids');
const { localDateString } = require('../domain/deadline');
const { ORDER_STATUS, labelOf } = require('../domain/orderState');
const { zoneLabel } = require('../domain/serviceArea');
const { EVENTS } = require('./notificationComponent');
const { createAuditor } = require('./audit');
const { amountToCollect, labelName } = require('./presenters');

/**
 * ADR-0011: Noon Run groups existing delivery assignments into one courier trip.
 * It does not replace single-order delivery.
 */
function createDeliveryRuns({ repos, clock, delivery, notifications }) {
  const nowIso = () => clock.now().toISOString();
  const audit = createAuditor({ repos, clock });

  function activeCourierOrThrow(restaurantId, deliveryPersonId) {
    const person = repos.accounts.findDeliveryPerson(restaurantId, deliveryPersonId);
    if (!person || person.status !== 'ACTIVE') {
      throw new AppError('DEL-001', 'This delivery person does not work for your restaurant');
    }
    return person;
  }

  function ensureNoUnfinishedRun(restaurantId, deliveryPersonId) {
    const existing = repos.orders.findCurrentRunForPerson(restaurantId, deliveryPersonId);
    if (existing) {
      throw new AppError('DEL-001', 'This delivery person already has an unfinished run');
    }
  }

  function publishAssigned(order, deliveryPersonId) {
    notifications.publish(EVENTS.DELIVERY_ASSIGNED, {
      orderId: order.orderId,
      restaurantId: order.restaurantId,
      customerId: order.customerId,
      deliveryPersonId,
      status: ORDER_STATUS.ASSIGNED,
    });
    notifications.publish(EVENTS.ORDER_STATUS_CHANGED, {
      orderId: order.orderId,
      restaurantId: order.restaurantId,
      customerId: order.customerId,
      status: ORDER_STATUS.ASSIGNED,
    });
  }

  function publishDispatched(order, deliveryPersonId) {
    const base = { orderId: order.orderId, restaurantId: order.restaurantId, customerId: order.customerId, deliveryPersonId };
    notifications.publish(EVENTS.DELIVERY_STATUS_CHANGED, { ...base, status: ORDER_STATUS.OUT_FOR_DELIVERY });
    notifications.publish(EVENTS.ORDER_STATUS_CHANGED, { ...base, status: ORDER_STATUS.OUT_FOR_DELIVERY });
  }

  function stopDone(assignments) {
    return assignments.length > 0 && assignments.every((a) => a.status === 'COMPLETED' || a.status === 'FAILED');
  }

  function groupStops(rows) {
    const byStop = new Map();
    for (const row of rows) {
      const n = row.stopNumber;
      if (!byStop.has(n)) byStop.set(n, []);
      byStop.get(n).push(row);
    }
    return [...byStop.entries()].sort((a, b) => a[0] - b[0]).map(([number, bags]) => ({ number, bags }));
  }

  function stopView(number, bags, itemsByOrder) {
    const first = bags[0];
    const done = stopDone(bags);
    return {
      number,
      workplace: {
        organizationId: first.organizationId,
        name: first.organizationName,
        zone: zoneLabel(first.organizationZone),
        latitude: first.organizationLat ?? null,
        longitude: first.organizationLng ?? null,
      },
      done,
      bags: bags.map((a) => ({
        assignmentId: a.assignmentId,
        orderId: a.orderId,
        bagNumber: a.bagNumber,
        customerName: labelName(a.customerName),
        status: a.status,
        orderStatus: a.orderStatus,
        orderStatusLabel: labelOf(a.orderStatus),
        cashToCollect: amountToCollect({ paymentMethod: a.paymentMethod, paymentStatus: a.paymentStatus, totalMillimes: a.totalMillimes }),
        items: (itemsByOrder.get(a.orderId) || []).map((i) => ({ name: i.nameSnapshot, quantity: i.quantity })),
      })),
    };
  }

  function computeRunProgress(assignments) {
    const stops = groupStops(assignments);
    const doneStops = stops.filter((s) => stopDone(s.bags)).length;
    const current = stops.find((s) => !stopDone(s.bags));
    return {
      stopCount: stops.length,
      doneStops,
      currentStop: current ? current.number : null,
      finished: stops.length > 0 && doneStops === stops.length,
    };
  }

  function assertRunOwner(principal, run) {
    if (!run || run.deliveryPersonId !== principal.subjectId || run.restaurantId !== principal.restaurantId) {
      throw new AppError('NOT-FOUND', 'Run not found');
    }
  }

  function listRuns(restaurantId) {
    const serviceDate = localDateString(clock.now());
    const runs = repos.orders.listRunsForRestaurant(restaurantId, serviceDate);
    return runs.map((run) => {
      const assignments = repos.orders.listAssignmentsForRun(restaurantId, run.runId);
      const progress = computeRunProgress(assignments);
      const stops = groupStops(assignments).map(({ number, bags }) => ({
        number,
        workplaceName: bags[0].organizationName,
        zone: zoneLabel(bags[0].organizationZone),
        bagCount: bags.length,
        done: stopDone(bags),
      }));
      return {
        runId: run.runId,
        restaurantId: run.restaurantId,
        serviceDate: run.serviceDate,
        deliveryPersonId: run.deliveryPersonId,
        deliveryPersonName: run.deliveryPersonName,
        createdAt: run.createdAt,
        startedAt: run.startedAt,
        ...progress,
        stops,
      };
    });
  }

  /**
   * US-41: create a Noon Run. All-or-none in one unitOfWork.
   */
  function createRun(principal, restaurantId, { deliveryPersonId, orderIds }) {
    const serviceDate = localDateString(clock.now());
    activeCourierOrThrow(restaurantId, deliveryPersonId);
    ensureNoUnfinishedRun(restaurantId, deliveryPersonId);

    // Validate and collect orders before writing anything.
    const seenWorkplaces = new Map();
    let nextStop = 1;
    const planned = [];
    const seenOrderIds = new Set();
    for (const orderId of orderIds) {
      if (seenOrderIds.has(orderId)) throw new AppError('VAL-001', 'Duplicate order in run');
      seenOrderIds.add(orderId);
      const row = repos.orders.findQueueEntry(restaurantId, orderId);
      if (!row) throw new AppError('NOT-FOUND', `Order not found: ${orderId}`);
      if (row.serviceDate !== serviceDate) {
        throw new AppError('DEL-001', `Order is not for today and cannot join this run: ${orderId}`);
      }
      if (row.status !== ORDER_STATUS.IN_PREPARATION) {
        throw new AppError('DEL-001', `Order is not ready to join a run (must be IN_PREPARATION): ${orderId}`);
      }
      if (repos.orders.findAssignmentForOrder(orderId)) {
        throw new AppError('DEL-001', `Order is already assigned and cannot join this run: ${orderId}`);
      }
      if (!seenWorkplaces.has(row.organizationId)) {
        seenWorkplaces.set(row.organizationId, nextStop++);
      }
      planned.push({ orderId, stopNumber: seenWorkplaces.get(row.organizationId), order: row });
    }

    const runId = newId('run');
    const createdAt = nowIso();
    repos.unitOfWork(() => {
      // Re-check inside transaction (race safety).
      ensureNoUnfinishedRun(restaurantId, deliveryPersonId);
      repos.orders.insertRun({ runId, restaurantId, deliveryPersonId, serviceDate, createdAt });
      for (const p of planned) {
        // Re-check assignment inside tx.
        const current = repos.orders.findForRestaurant(restaurantId, p.orderId);
        if (!current) throw new AppError('NOT-FOUND', `Order not found: ${p.orderId}`);
        if (current.status !== ORDER_STATUS.IN_PREPARATION) {
          throw new AppError('DEL-001', `Order is not ready to join a run (must be IN_PREPARATION): ${p.orderId}`);
        }
        if (repos.orders.findAssignmentForOrder(p.orderId)) {
          throw new AppError('DEL-001', `Order is already assigned and cannot join this run: ${p.orderId}`);
        }
        delivery.assignOneInTx({ principal, restaurantId, order: current, deliveryPersonId, runId, stopNumber: p.stopNumber });
      }
      audit(principal, { restaurantId, action: 'DELIVERY_RUN_CREATED', entity: 'delivery_run', entityId: runId, detail: { deliveryPersonId, orderCount: planned.length } });
    });

    // After commit: publish assignment/status events per order.
    for (const p of planned) {
      const order = repos.orders.findForRestaurant(restaurantId, p.orderId);
      publishAssigned(order, deliveryPersonId);
    }

    return getRun(restaurantId, runId);
  }

  function getRun(restaurantId, runId) {
    const run = repos.orders.findRun(restaurantId, runId);
    if (!run) throw new AppError('NOT-FOUND', 'Run not found');
    const assignments = repos.orders.listAssignmentsForRun(restaurantId, runId);
    const progress = computeRunProgress(assignments);
    const itemsByOrder = repos.orders.listItemsForOrders(assignments.map((a) => a.orderId));
    const stops = groupStops(assignments).map(({ number, bags }) => stopView(number, bags, itemsByOrder));
    return {
      runId: run.runId,
      restaurantId: run.restaurantId,
      serviceDate: run.serviceDate,
      deliveryPersonId: run.deliveryPersonId,
      deliveryPersonName: run.deliveryPersonName,
      createdAt: run.createdAt,
      startedAt: run.startedAt,
      ...progress,
      stops,
    };
  }

  /**
   * US-41: reassign whole run before it starts.
   */
  function changeCourier(principal, restaurantId, runId, deliveryPersonId) {
    activeCourierOrThrow(restaurantId, deliveryPersonId);
    const run = repos.orders.findRun(restaurantId, runId);
    if (!run) throw new AppError('NOT-FOUND', 'Run not found');
    if (run.startedAt) throw new AppError('DEL-001', 'The run has already started and cannot be reassigned');
    ensureNoUnfinishedRun(restaurantId, deliveryPersonId);

    const previousCourierId = run.deliveryPersonId;
    repos.unitOfWork(() => {
      const fresh = repos.orders.findRun(restaurantId, runId);
      if (!fresh) throw new AppError('NOT-FOUND', 'Run not found');
      if (fresh.startedAt) throw new AppError('DEL-001', 'The run has already started and cannot be reassigned');
      ensureNoUnfinishedRun(restaurantId, deliveryPersonId);
      repos.orders.updateRunCourier({ restaurantId, runId, deliveryPersonId });
      repos.orders.updateAssignmentsCourierForRun({ restaurantId, runId, deliveryPersonId });
      audit(principal, { restaurantId, action: 'DELIVERY_RUN_REASSIGNED', entity: 'delivery_run', entityId: runId, detail: { previousCourierId, deliveryPersonId } });
    });

    // Refresh both couriers' screens / order boards via status-neutral events.
    const assignments = repos.orders.listAssignmentsForRun(restaurantId, runId);
    for (const a of assignments) {
      notifications.publish(EVENTS.DELIVERY_ASSIGNED, {
        orderId: a.orderId,
        restaurantId,
        customerId: a.customerId,
        deliveryPersonId,
        previousDeliveryPersonId: previousCourierId,
        runId,
        status: a.orderStatus,
      });
    }
    return getRun(restaurantId, runId);
  }

  /**
   * US-42: courier's current unfinished run.
   */
  function getCurrentRun(principal) {
    const run = repos.orders.findCurrentRunForPerson(principal.restaurantId, principal.subjectId);
    if (!run) return null;
    const assignments = repos.orders.listAssignmentsForRun(principal.restaurantId, run.runId);
    const itemsByOrder = repos.orders.listItemsForOrders(assignments.map((a) => a.orderId));
    const stops = groupStops(assignments).map(({ number, bags }) => stopView(number, bags, itemsByOrder));
    const progress = computeRunProgress(assignments);
    const totalCashToCollect = stops.flatMap((s) => s.bags)
      .filter((b) => b.status !== 'COMPLETED' && b.status !== 'FAILED')
      .reduce((sum, b) => sum + b.cashToCollect, 0);
    return {
      runId: run.runId,
      restaurantId: run.restaurantId,
      serviceDate: run.serviceDate,
      deliveryPersonId: run.deliveryPersonId,
      deliveryPersonName: run.deliveryPersonName,
      createdAt: run.createdAt,
      startedAt: run.startedAt,
      ...progress,
      totalCashToCollect,
      stops,
    };
  }

  /**
   * US-42: start the whole run (all assignments/orders) in one transaction.
   */
  function startRun(principal, runId) {
    const run = repos.orders.findRun(principal.restaurantId, runId);
    if (!run) throw new AppError('NOT-FOUND', 'Run not found');
    assertRunOwner(principal, run);
    if (run.startedAt) throw new AppError('DEL-001', 'This run has already started');

    const affected = [];
    repos.unitOfWork(() => {
      const fresh = repos.orders.findRun(principal.restaurantId, runId);
      if (!fresh) throw new AppError('NOT-FOUND', 'Run not found');
      if (fresh.startedAt) throw new AppError('DEL-001', 'This run has already started');
      const assignments = repos.orders.listAssignmentsForRun(principal.restaurantId, runId);
      if (assignments.length === 0) throw new AppError('DEL-001', 'This run has no orders');
      for (const a of assignments) {
        const order = repos.orders.findForRestaurant(principal.restaurantId, a.orderId);
        if (!order) throw new AppError('NOT-FOUND', `Order not found: ${a.orderId}`);
        delivery.startOneInTx({ principal, assignment: a, order });
        affected.push({ order, deliveryPersonId: a.deliveryPersonId });
      }
      repos.orders.setRunStarted(principal.restaurantId, runId, nowIso());
      audit(principal, { restaurantId: principal.restaurantId, action: 'DELIVERY_RUN_STARTED', entity: 'delivery_run', entityId: runId, detail: { orderCount: affected.length } });
    });

    for (const a of affected) publishDispatched(a.order, a.deliveryPersonId);
    return getCurrentRun(principal);
  }

  return { createRun, listRuns, getRun, changeCourier, getCurrentRun, startRun, computeRunProgress, groupStops, stopDone };
}

module.exports = { createDeliveryRuns };
