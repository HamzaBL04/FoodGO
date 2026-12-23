'use strict';

const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { requireRole, validate } = require('../middleware');
const { schemas } = require('../schemas');

/**
 * /delivery/... — Delivery Interface (SDD §5.1.4). Delivery person only;
 * every action is authorised against the caller's own assignment (BR-08).
 */
function deliveryRoutes({ components, config }) {
  const router = express.Router();
  const { delivery, tracking } = components;
  router.use(requireRole('DELIVERY'));
  // ADR-0009: cap location pings per courier even if watchPosition is misconfigured.
  const pingLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: config?.isTest ? 10000 : 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'DEL-001', message: 'Too many location updates' } },
  });

  router.get('/assignments', (req, res) => res.json({ assignments: delivery.listMyAssignments(req.principal) }));
  router.get('/assignments/:assignmentId', (req, res) => {
    res.json({ assignment: delivery.getAssignmentDetail(req.principal, req.params.assignmentId) });
  });
  router.post('/assignments/:assignmentId/start', (req, res) => {
    res.json({ assignment: delivery.startDelivery(req.principal, req.params.assignmentId) });
  });
  router.post('/assignments/:assignmentId/confirm', validate(schemas.confirmDelivery), (req, res) => {
    res.json({ assignment: delivery.confirmDelivery(req.principal, req.params.assignmentId, req.valid) });
  });
  // ADR-0008 / US-20: the assignee records a failed delivery, with a reason.
  router.post('/assignments/:assignmentId/fail', validate(schemas.closeWithReason), (req, res) => {
    res.json({ assignment: delivery.failDelivery(req.principal, req.params.assignmentId, req.valid) });
  });
  // ADR-0009: live courier location ping (own, started assignment only).
  router.post('/assignments/:assignmentId/location', pingLimiter, validate(schemas.locationPing), (req, res) => {
    res.json({ location: tracking.recordPing(req.principal, req.params.assignmentId, req.valid) });
  });
  router.get('/assignments/:assignmentId/tracking', async (req, res, next) => {
    try {
      const assignment = delivery.getAssignmentDetail(req.principal, req.params.assignmentId);
      res.json({ tracking: await tracking.getTracking(req.principal, assignment.order.orderId) });
    } catch (err) {
      next(err);
    }
  });

  // ADR-0011 / US-42: Noon Run (courier current run + start).
  router.get('/runs/current', (req, res) => {
    res.json({ run: components.deliveryRuns.getCurrentRun(req.principal) });
  });
  router.post('/runs/:runId/start', (req, res) => {
    res.json({ run: components.deliveryRuns.startRun(req.principal, req.params.runId) });
  });
  // ADR-0011 / US-43: live courier location for the current stop of a run.
  router.post('/runs/:runId/location', pingLimiter, validate(schemas.locationPing), (req, res) => {
    res.json({ location: components.tracking.recordRunPing(req.principal, req.params.runId, req.valid) });
  });
  // ADR-0011 / US-42: courier map for the active run (stops + route to current stop).
  router.get('/runs/:runId/tracking', async (req, res, next) => {
    try {
      res.json({ tracking: await components.tracking.getRunTracking(req.principal, req.params.runId) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { deliveryRoutes };
