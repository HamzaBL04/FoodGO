'use strict';

const express = require('express');
const { requireRole, requireRestaurantScope, validate } = require('../middleware');
const { schemas } = require('../schemas');
const { AppError } = require('../../domain/errors');

/** /customer/orders — submit, list own, get own (UC-01, UC-12). */
function customerOrderRoutes({ components }) {
  const router = express.Router();
  const { orders } = components;
  router.use(requireRole('CUSTOMER'));

  router.post('/', validate(schemas.submitOrder), (req, res) => {
    const key = req.get('Idempotency-Key');
    if (key !== undefined && !/^[A-Za-z0-9-]{8,64}$/.test(key)) throw new AppError('VAL-001', 'Invalid Idempotency-Key');
    const { order, replayed } = orders.submitOrder(req.principal, req.valid, { idempotencyKey: key });
    res.status(replayed ? 200 : 201).json({ order, confirmation: `Order ${order.orderId} confirmed` });
  });
  router.get('/', (req, res) => res.json({ orders: orders.listOwnOrders(req.principal) }));
  router.get('/:orderId', (req, res) => res.json({ order: orders.getOwnOrder(req.principal, req.params.orderId) }));
  // ADR-0009: live map + ETA for this customer's own order only (BR-15).
  router.get('/:orderId/tracking', async (req, res, next) => {
    try {
      res.json({ tracking: await components.tracking.getTracking(req.principal, req.params.orderId) });
    } catch (err) {
      next(err);
    }
  });
  // ADR-0008 / US-29: cancel before the deadline, own orders only.
  router.post('/:orderId/cancel', (req, res) => res.json({ order: orders.cancelOrder(req.principal, req.params.orderId) }));

  return router;
}

/** /restaurants/:restaurantId/orders — the restaurant's queue (FR-15, FR-16). */
function restaurantOrderRoutes({ components }) {
  const router = express.Router({ mergeParams: true });
  const { orders } = components;
  router.use(requireRole('STAFF'), requireRestaurantScope);

  router.get('/', (req, res) => {
    const date = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : undefined;
    res.json({ orders: orders.listRestaurantOrders(req.params.restaurantId, date) });
  });
  // US-39 / ADR-0010: start all of today's waiting orders, after the deadline.
  router.post('/start-all', (req, res) => res.json(orders.startAllPreparation(req.principal, req.params.restaurantId)));
  router.post('/:orderId/start-preparation', (req, res) => {
    res.json({ order: orders.startPreparation(req.principal, req.params.restaurantId, req.params.orderId) });
  });
  // ADR-0008: reject before assignment, with a reason the customer sees.
  router.post('/:orderId/reject', validate(schemas.closeWithReason), (req, res) => {
    res.json({ order: orders.rejectOrder(req.principal, req.params.restaurantId, req.params.orderId, req.valid) });
  });
  // FR-19: assign to one of this restaurant's own delivery personnel (Delivery Management).
  router.post('/:orderId/assign', validate(schemas.assign), (req, res) => {
    const { restaurantId, orderId } = req.params;
    res.json({ order: components.delivery.assignOrder(req.principal, restaurantId, orderId, req.valid.deliveryPersonId) });
  });
  // ADR-0009: staff map for an order in their own restaurant (BR-15).
  router.get('/:orderId/tracking', async (req, res, next) => {
    try {
      res.json({ tracking: await components.tracking.getTracking(req.principal, req.params.orderId) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

/**
 * GET /events — Server-Sent Events. FR-24's live status view (E-04):
 * each viewer receives only the events BR-15 allows them to see.
 */
function eventRoutes({ components }) {
  const router = express.Router();
  const { notifications } = components;

  router.get('/', requireRole('CUSTOMER', 'STAFF', 'DELIVERY'), (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    const unsubscribe = notifications.subscribe((event) => {
      if (!notifications.visibleTo(req.principal, event)) return;
      const minimal = { type: event.type, orderId: event.orderId, status: event.status, at: event.at };
      if (event.type === 'DeliveryLocationUpdated') {
        minimal.latitude = event.latitude;
        minimal.longitude = event.longitude;
        minimal.etaMinutes = event.etaMinutes;
      }
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(minimal)}\n\n`);
    });
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => {
      clearInterval(ping);
      unsubscribe();
    });
  });

  return router;
}

module.exports = { customerOrderRoutes, restaurantOrderRoutes, eventRoutes };
