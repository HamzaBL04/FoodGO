'use strict';

const { mapRow, mapRows, requireScope } = require('./helpers');

function groupBy(rows, key) {
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row[key])) map.set(row[key], []);
    map.get(row[key]).push(row);
  }
  return map;
}

/**
 * The order aggregate: orders, order_item, payment, delivery_assignment.
 * Three disjoint read scopes (SDD §5.2.1): own orders (customer), own
 * restaurant's orders (staff), own assignments (delivery person).
 */
// The restaurant queue row: order + the customer information staff need to
// verify it (FR-16). Shared by the list and the single-order lookup.
const QUEUE_SELECT = `SELECT o.*, c.full_name AS customer_name, c.phone_number AS customer_phone,
    org.organization_id, org.name AS organization_name, org.service_zone AS organization_zone, rc.eligible AS customer_eligible
  FROM orders o
  JOIN customer c ON c.customer_id = o.customer_id
  JOIN organization org ON org.organization_id = c.organization_id
  JOIN restaurant_customer rc ON rc.restaurant_id = o.restaurant_id AND rc.customer_id = o.customer_id`;

function createOrderRepository(db) {
  const st = {
    insertOrder: db.prepare(`INSERT INTO orders (order_id, customer_id, restaurant_id, status, total_millimes,
        payment_method, payment_status, created_at, service_date, deadline_snapshot, updated_at, client_request_id,
        destination_lat, destination_lng, destination_source)
      VALUES (@orderId, @customerId, @restaurantId, @status, @totalMillimes, @paymentMethod, @paymentStatus,
        @createdAt, @serviceDate, @deadlineSnapshot, @createdAt, @clientRequestId,
        @destinationLat, @destinationLng, @destinationSource)`),
    orderByRequest: db.prepare('SELECT order_id FROM orders WHERE customer_id = ? AND client_request_id = ?'),
    insertItem: db.prepare(`INSERT INTO order_item (order_item_id, order_id, menu_item_id, name_snapshot, quantity, unit_price_millimes)
      VALUES (@orderItemId, @orderId, @menuItemId, @nameSnapshot, @quantity, @unitPriceMillimes)`),
    itemsForOrder: db.prepare('SELECT * FROM order_item WHERE order_id = ? ORDER BY name_snapshot'),
    itemsForOrders: db.prepare(`SELECT * FROM order_item
      WHERE order_id IN (SELECT value FROM json_each(?)) ORDER BY order_id, name_snapshot`),
    assignmentsForOrders: db.prepare(`SELECT a.*, d.full_name AS delivery_person_name FROM delivery_assignment a
      JOIN delivery_person d ON d.delivery_person_id = a.delivery_person_id
      WHERE a.order_id IN (SELECT value FROM json_each(?))`),
    orderForCustomer: db.prepare(`SELECT o.*, r.name AS restaurant_name FROM orders o
      JOIN restaurant r ON r.restaurant_id = o.restaurant_id WHERE o.order_id = ? AND o.customer_id = ?`),
    ordersForCustomer: db.prepare(`SELECT o.*, r.name AS restaurant_name FROM orders o
      JOIN restaurant r ON r.restaurant_id = o.restaurant_id WHERE o.customer_id = ? ORDER BY o.created_at DESC LIMIT 50`),
    ordersForCustomerOnDate: db.prepare(`SELECT o.*, r.name AS restaurant_name FROM orders o
      JOIN restaurant r ON r.restaurant_id = o.restaurant_id
      WHERE o.customer_id = @customerId AND o.service_date = @serviceDate
      ORDER BY o.created_at DESC`),
    lastDeliveredForCustomer: db.prepare(`SELECT o.*, r.name AS restaurant_name FROM orders o
      JOIN restaurant r ON r.restaurant_id = o.restaurant_id
      WHERE o.customer_id = @customerId AND o.restaurant_id = @restaurantId AND o.status = 'DELIVERED'
      ORDER BY o.closed_at DESC, o.created_at DESC LIMIT 1`),
    orderForRestaurant: db.prepare('SELECT * FROM orders WHERE order_id = ? AND restaurant_id = ?'),
    ordersForRestaurant: db.prepare(`${QUEUE_SELECT}
      WHERE o.restaurant_id = @restaurantId AND o.service_date = @serviceDate
      ORDER BY o.created_at`),
    queueEntry: db.prepare(`${QUEUE_SELECT} WHERE o.restaurant_id = @restaurantId AND o.order_id = @orderId`),
    updateStatus: db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE order_id = ? AND restaurant_id = ?'),
    // ADR-0010: the next number of that restaurant's day. MAX, not COUNT, so
    // the number of a rejected order is never given to another bag.
    giveBagNumber: db.prepare(`UPDATE orders SET bag_number = (
        SELECT COALESCE(MAX(d.bag_number), 0) + 1 FROM orders d
        WHERE d.restaurant_id = orders.restaurant_id AND d.service_date = orders.service_date)
      WHERE order_id = ? AND restaurant_id = ? AND bag_number IS NULL`),
    closeOrder: db.prepare(`UPDATE orders SET status = @status, closed_reason_code = @reasonCode, closed_reason_note = @note,
        closed_at = @at, updated_at = @at WHERE order_id = @orderId AND restaurant_id = @restaurantId`),
    projectPaymentStatus: db.prepare('UPDATE orders SET payment_status = ?, updated_at = ? WHERE order_id = ?'),

    insertPayment: db.prepare(`INSERT INTO payment (payment_id, order_id, method, status, provider_reference, amount_millimes, created_at, updated_at)
      VALUES (@paymentId, @orderId, @method, @status, @providerReference, @amountMillimes, @createdAt, @createdAt)`),
    currentPayment: db.prepare('SELECT * FROM payment WHERE order_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1'),
    updatePayment: db.prepare('UPDATE payment SET status = ?, provider_reference = COALESCE(?, provider_reference), updated_at = ? WHERE payment_id = ?'),

    insertAssignment: db.prepare(`INSERT INTO delivery_assignment (assignment_id, order_id, delivery_person_id, restaurant_id, status, assigned_at)
      VALUES (@assignmentId, @orderId, @deliveryPersonId, @restaurantId, 'ASSIGNED', @assignedAt)`),
    assignmentForOrder: db.prepare(`SELECT a.*, d.full_name AS delivery_person_name FROM delivery_assignment a
      JOIN delivery_person d ON d.delivery_person_id = a.delivery_person_id WHERE a.order_id = ?`),
    assignmentForPerson: db.prepare(`SELECT * FROM delivery_assignment
      WHERE assignment_id = ? AND delivery_person_id = ? AND restaurant_id = ?`),
    assignmentsForPerson: db.prepare(`SELECT a.*, o.status AS order_status, o.bag_number, o.total_millimes, o.payment_method, o.payment_status,
        c.full_name AS customer_name, org.name AS organization_name, org.service_zone AS organization_zone
      FROM delivery_assignment a
      JOIN orders o ON o.order_id = a.order_id
      JOIN customer c ON c.customer_id = o.customer_id
      JOIN organization org ON org.organization_id = c.organization_id
      WHERE a.delivery_person_id = ? AND a.restaurant_id = ?
      ORDER BY (a.status IN ('COMPLETED', 'FAILED')), a.assigned_at DESC LIMIT 50`),
    dailyItemQuantities: db.prepare(`SELECT o.service_date, oi.menu_item_id, SUM(oi.quantity) AS quantity
      FROM orders o JOIN order_item oi ON oi.order_id = o.order_id
      WHERE o.restaurant_id = @restaurantId AND o.service_date >= @fromDate AND o.service_date < @toDate
        AND o.status NOT IN ('CANCELLED', 'REJECTED') -- never cooked (ADR-0008, orderState NOT_COOKED)
      GROUP BY o.service_date, oi.menu_item_id`),
    // Grouped by dish id, not by the name on the ticket, so a dish renamed
    // during the day still counts once. Same exclusions as the forecast above.
    kitchenTotals: db.prepare(`SELECT oi.menu_item_id, mi.name, SUM(oi.quantity) AS quantity
      FROM orders o JOIN order_item oi ON oi.order_id = o.order_id JOIN menu_item mi ON mi.menu_item_id = oi.menu_item_id
      WHERE o.restaurant_id = ? AND o.service_date = ? AND o.status NOT IN ('CANCELLED', 'REJECTED')
      GROUP BY oi.menu_item_id`),
    countCooked: db.prepare(`SELECT COUNT(*) AS n FROM orders
      WHERE restaurant_id = ? AND service_date = ? AND status NOT IN ('CANCELLED', 'REJECTED')`),
    updateAssignment: db.prepare(`UPDATE delivery_assignment SET status = @status,
        started_at = COALESCE(@startedAt, started_at), completed_at = COALESCE(@completedAt, completed_at)
      WHERE assignment_id = @assignmentId AND restaurant_id = @restaurantId`),

    // ADR-0011: Noon Runs group existing delivery assignments.
    insertRun: db.prepare(`INSERT INTO delivery_run (run_id, restaurant_id, delivery_person_id, service_date, created_at)
      VALUES (@runId, @restaurantId, @deliveryPersonId, @serviceDate, @createdAt)`),
    findRun: db.prepare(`SELECT r.*, d.full_name AS delivery_person_name
      FROM delivery_run r JOIN delivery_person d ON d.delivery_person_id = r.delivery_person_id
      WHERE r.run_id = ? AND r.restaurant_id = ?`),
    listRunsForRestaurant: db.prepare(`SELECT r.*, d.full_name AS delivery_person_name
      FROM delivery_run r JOIN delivery_person d ON d.delivery_person_id = r.delivery_person_id
      WHERE r.restaurant_id = ? AND r.service_date = ?
      ORDER BY r.created_at DESC`),
    listAssignmentsForRun: db.prepare(`SELECT a.*, o.status AS order_status, o.bag_number, o.total_millimes, o.payment_method, o.payment_status,
        o.customer_id, c.full_name AS customer_name, org.organization_id, org.name AS organization_name,
        org.service_zone AS organization_zone, org.latitude AS organization_lat, org.longitude AS organization_lng
      FROM delivery_assignment a
      JOIN orders o ON o.order_id = a.order_id
      JOIN customer c ON c.customer_id = o.customer_id
      JOIN organization org ON org.organization_id = c.organization_id
      WHERE a.run_id = ? AND a.restaurant_id = ?
      ORDER BY a.stop_number, a.assigned_at`),
    findCurrentRunForPerson: db.prepare(`SELECT r.*, d.full_name AS delivery_person_name
      FROM delivery_run r JOIN delivery_person d ON d.delivery_person_id = r.delivery_person_id
      WHERE r.delivery_person_id = ? AND r.restaurant_id = ?
        AND EXISTS (
          SELECT 1 FROM delivery_assignment a
          WHERE a.run_id = r.run_id AND a.restaurant_id = r.restaurant_id
            AND a.status NOT IN ('COMPLETED', 'FAILED')
        )
      ORDER BY r.created_at DESC LIMIT 1`),
    setRunStarted: db.prepare('UPDATE delivery_run SET started_at = ? WHERE run_id = ? AND restaurant_id = ? AND started_at IS NULL'),
    attachAssignmentToRun: db.prepare('UPDATE delivery_assignment SET run_id = @runId, stop_number = @stopNumber WHERE assignment_id = @assignmentId AND restaurant_id = @restaurantId'),
    updateRunCourier: db.prepare('UPDATE delivery_run SET delivery_person_id = @deliveryPersonId WHERE run_id = @runId AND restaurant_id = @restaurantId'),
    updateAssignmentsCourierForRun: db.prepare('UPDATE delivery_assignment SET delivery_person_id = @deliveryPersonId WHERE run_id = @runId AND restaurant_id = @restaurantId'),
    orderIdsByRunStop: db.prepare(`SELECT a.order_id FROM delivery_assignment a
      WHERE a.run_id = ? AND a.restaurant_id = ? AND a.stop_number = ?`),
    runStopInfoForOrder: db.prepare(`SELECT a.order_id, a.run_id, a.stop_number,
        (SELECT COUNT(DISTINCT a2.stop_number) FROM delivery_assignment a2 WHERE a2.run_id = a.run_id) AS total_stops
      FROM delivery_assignment a WHERE a.order_id = ? AND a.run_id IS NOT NULL`),
    runStopInfoForOrders: db.prepare(`SELECT a.order_id, a.run_id, a.stop_number,
        (SELECT COUNT(DISTINCT a2.stop_number) FROM delivery_assignment a2 WHERE a2.run_id = a.run_id) AS total_stops
      FROM delivery_assignment a
      WHERE a.run_id IS NOT NULL AND a.order_id IN (SELECT value FROM json_each(?))`),
    assignmentsForRuns: db.prepare(`SELECT assignment_id, order_id, run_id, stop_number, status
      FROM delivery_assignment WHERE run_id IN (SELECT value FROM json_each(?)) ORDER BY run_id, stop_number`),

    // ADR-0009: live tracking. No ping history is ever returned to a client;
    // only the latest ping is read, and old rows are pruned.
    trackingContext: db.prepare(`SELECT o.order_id, o.customer_id, o.restaurant_id, o.status AS order_status,
        o.destination_lat, o.destination_lng, o.destination_source,
        r.name AS restaurant_name, r.latitude AS restaurant_lat, r.longitude AS restaurant_lng,
        org.name AS organization_name,
        a.assignment_id, a.status AS assignment_status, a.delivery_person_id
      FROM orders o
      JOIN restaurant r ON r.restaurant_id = o.restaurant_id
      JOIN customer c ON c.customer_id = o.customer_id
      JOIN organization org ON org.organization_id = c.organization_id
      LEFT JOIN delivery_assignment a ON a.order_id = o.order_id
      WHERE o.order_id = ?`),
    insertPing: db.prepare(`INSERT INTO delivery_location_ping
        (ping_id, assignment_id, delivery_person_id, latitude, longitude, accuracy_m, recorded_at)
      VALUES (@pingId, @assignmentId, @deliveryPersonId, @latitude, @longitude, @accuracyMeters, @recordedAt)`),
    latestPing: db.prepare(`SELECT * FROM delivery_location_ping
      WHERE assignment_id = ? ORDER BY recorded_at DESC, rowid DESC LIMIT 1`),
    prunePings: db.prepare('DELETE FROM delivery_location_ping WHERE recorded_at < ?'),
  };

  return {
    insertOrder: (o) => st.insertOrder.run({
      clientRequestId: null, destinationLat: null, destinationLng: null, destinationSource: null, ...o,
    }),
    findOrderIdByRequest: (customerId, clientRequestId) => st.orderByRequest.get(customerId, clientRequestId)?.order_id || null,
    insertOrderItem: (i) => st.insertItem.run(i),
    listItems: (orderId) => mapRows(st.itemsForOrder.all(orderId)),
    /** Batch load (replaces one query per order): Map orderId -> items. */
    listItemsForOrders: (orderIds) => groupBy(mapRows(st.itemsForOrders.all(JSON.stringify(orderIds))), 'orderId'),
    /** Batch load: Map orderId -> assignment. */
    listAssignmentsForOrders: (orderIds) =>
      new Map(mapRows(st.assignmentsForOrders.all(JSON.stringify(orderIds))).map((a) => [a.orderId, a])),

    findForCustomer: (customerId, orderId) => mapRow(st.orderForCustomer.get(orderId, customerId)),
    listForCustomer: (customerId) => mapRows(st.ordersForCustomer.all(customerId)),
    listForCustomerOnDate: (customerId, serviceDate) => mapRows(st.ordersForCustomerOnDate.all({ customerId, serviceDate })),
    findLastDeliveredForCustomer: (customerId, restaurantId) => mapRow(st.lastDeliveredForCustomer.get({ customerId, restaurantId })),
    findForRestaurant: (restaurantId, orderId) => {
      requireScope(restaurantId);
      return mapRow(st.orderForRestaurant.get(orderId, restaurantId));
    },
    listForRestaurant: (restaurantId, serviceDate) => {
      requireScope(restaurantId);
      return mapRows(st.ordersForRestaurant.all({ restaurantId, serviceDate }));
    },
    findQueueEntry: (restaurantId, orderId) => {
      requireScope(restaurantId);
      return mapRow(st.queueEntry.get({ restaurantId, orderId }));
    },
    updateStatus: (restaurantId, orderId, status, at) => {
      requireScope(restaurantId);
      return st.updateStatus.run(status, at, orderId, restaurantId);
    },
    /** ADR-0010: gives the order its bag number, once; a second call changes nothing. */
    giveBagNumber: (restaurantId, orderId) => {
      requireScope(restaurantId);
      return st.giveBagNumber.run(orderId, restaurantId);
    },
    /** ADR-0008: moves the order to an end state and records why, in one statement. */
    closeOrder: ({ restaurantId, orderId, status, reasonCode, note, at }) => {
      requireScope(restaurantId);
      return st.closeOrder.run({ restaurantId, orderId, status, reasonCode, note: note || null, at });
    },

    insertPayment: (p) => st.insertPayment.run({ providerReference: null, ...p }),
    /** I-3 + D-03: the first payment row and the order's projection of its status, written together. */
    insertPaymentAndProject: (p) => {
      st.insertPayment.run({ providerReference: null, ...p });
      st.projectPaymentStatus.run(p.status, p.createdAt, p.orderId);
    },
    findCurrentPayment: (orderId) => mapRow(st.currentPayment.get(orderId)),
    /** D-03: the payment row is written and projected onto the order together. */
    updatePaymentAndProject: (payment, status, providerReference, at) => {
      st.updatePayment.run(status, providerReference || null, at, payment.paymentId);
      st.projectPaymentStatus.run(status, at, payment.orderId);
    },

    insertAssignment: (a) => {
      requireScope(a.restaurantId);
      return st.insertAssignment.run(a);
    },
    findAssignmentForOrder: (orderId) => mapRow(st.assignmentForOrder.get(orderId)),
    findAssignmentForPerson: (restaurantId, deliveryPersonId, assignmentId) => {
      requireScope(restaurantId);
      return mapRow(st.assignmentForPerson.get(assignmentId, deliveryPersonId, restaurantId));
    },
    listAssignmentsForPerson: (restaurantId, deliveryPersonId) => {
      requireScope(restaurantId);
      return mapRows(st.assignmentsForPerson.all(deliveryPersonId, restaurantId));
    },
    /** Forecast input: quantity sold per item per service day, [fromDate, toDate). */
    dailyItemQuantities: (restaurantId, fromDate, toDate) => {
      requireScope(restaurantId);
      return mapRows(st.dailyItemQuantities.all({ restaurantId, fromDate, toDate }));
    },
    /** Kitchen Day: portions per dish on one day, removed dishes included (US-35). */
    kitchenTotals: (restaurantId, serviceDate) => {
      requireScope(restaurantId);
      return mapRows(st.kitchenTotals.all(restaurantId, serviceDate));
    },
    /** Orders the kitchen cooks on one day (not cancelled, not rejected). */
    countCooked: (restaurantId, serviceDate) => {
      requireScope(restaurantId);
      return st.countCooked.get(restaurantId, serviceDate).n;
    },
    updateAssignment: (a) => {
      requireScope(a.restaurantId);
      return st.updateAssignment.run({ startedAt: null, completedAt: null, ...a });
    },

    findTrackingContext: (orderId) => mapRow(st.trackingContext.get(orderId)),
    insertPing: (p) => st.insertPing.run({ accuracyMeters: null, ...p }),
    findLatestPing: (assignmentId) => mapRow(st.latestPing.get(assignmentId)),
    /** Retention sweep over every delivery, finished ones included (ADR-0009). */
    prunePings: (beforeIso) => st.prunePings.run(beforeIso).changes,

    // --- ADR-0011 Noon Runs ---
    insertRun: (r) => {
      requireScope(r.restaurantId);
      return st.insertRun.run(r);
    },
    findRun: (restaurantId, runId) => {
      requireScope(restaurantId);
      return mapRow(st.findRun.get(runId, restaurantId));
    },
    listRunsForRestaurant: (restaurantId, serviceDate) => {
      requireScope(restaurantId);
      return mapRows(st.listRunsForRestaurant.all(restaurantId, serviceDate));
    },
    listAssignmentsForRun: (restaurantId, runId) => {
      requireScope(restaurantId);
      return mapRows(st.listAssignmentsForRun.all(runId, restaurantId));
    },
    findCurrentRunForPerson: (restaurantId, deliveryPersonId) => {
      requireScope(restaurantId);
      return mapRow(st.findCurrentRunForPerson.get(deliveryPersonId, restaurantId));
    },
    setRunStarted: (restaurantId, runId, startedAt) => {
      requireScope(restaurantId);
      return st.setRunStarted.run(startedAt, runId, restaurantId);
    },
    attachAssignmentToRun: ({ restaurantId, assignmentId, runId, stopNumber }) => {
      requireScope(restaurantId);
      return st.attachAssignmentToRun.run({ restaurantId, assignmentId, runId, stopNumber });
    },
    updateRunCourier: ({ restaurantId, runId, deliveryPersonId }) => {
      requireScope(restaurantId);
      return st.updateRunCourier.run({ restaurantId, runId, deliveryPersonId });
    },
    updateAssignmentsCourierForRun: ({ restaurantId, runId, deliveryPersonId }) => {
      requireScope(restaurantId);
      return st.updateAssignmentsCourierForRun.run({ restaurantId, runId, deliveryPersonId });
    },
    findRunStopInfoForOrder: (orderId) => mapRow(st.runStopInfoForOrder.get(orderId)),
    listRunStopInfoForOrders: (orderIds) =>
      new Map(mapRows(st.runStopInfoForOrders.all(JSON.stringify(orderIds))).map((r) => [r.orderId, r])),
    listAssignmentsForRuns: (runIds) => mapRows(st.assignmentsForRuns.all(JSON.stringify(runIds))),
  };
}

module.exports = { createOrderRepository };
