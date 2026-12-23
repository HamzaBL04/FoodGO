'use strict';

const express = require('express');
const { requireRole, requireRestaurantScope, validate } = require('../middleware');
const { schemas } = require('../schemas');

/**
 * /restaurants/:restaurantId/... — Restaurant Interface (SDD §5.1.3).
 * Staff only; the restaurant id in the path must be the caller's own.
 * Order and delivery routes are added by their components' route modules.
 */
function staffRoutes({ components }) {
  const router = express.Router({ mergeParams: true });
  const { restaurantManagement: rm } = components;
  router.use(requireRole('STAFF'), requireRestaurantScope);

  const rid = (req) => req.params.restaurantId;

  router.get('/settings', (req, res) => res.json({ settings: rm.getSettings(rid(req)) }));
  router.put('/settings', validate(schemas.settings), (req, res) => {
    res.json({ settings: rm.updateSettings(req.principal, rid(req), req.valid) });
  });

  router.get('/menu', (req, res) => res.json({ items: rm.getMenu(rid(req)) }));
  router.post('/menu/items', validate(schemas.menuItem), (req, res) => {
    res.status(201).json({ item: rm.addMenuItem(req.principal, rid(req), req.valid) });
  });
  router.patch('/menu/items/:menuItemId', validate(schemas.menuItemPatch), (req, res) => {
    res.json({ item: rm.updateMenuItem(req.principal, rid(req), req.params.menuItemId, req.valid) });
  });
  router.delete('/menu/items/:menuItemId', (req, res) => {
    rm.removeMenuItem(req.principal, rid(req), req.params.menuItemId);
    res.status(204).end();
  });

  router.get('/customers', (req, res) => res.json({ customers: rm.listCustomers(rid(req)) }));
  router.post('/customers', validate(schemas.registerCustomer), (req, res) => {
    res.status(201).json({ customer: rm.registerCustomer(req.principal, rid(req), req.valid) });
  });
  router.get('/customers/:customerId', (req, res) => {
    res.json({ customer: rm.getCustomer(rid(req), req.params.customerId) });
  });
  router.patch('/customers/:customerId', validate(schemas.customerPatch), (req, res) => {
    res.json({ customer: rm.updateCustomer(req.principal, rid(req), req.params.customerId, req.valid) });
  });

  // FR-31 (PROPOSED): AI-assisted demand forecast — advisory only.
  router.get('/forecast', async (req, res) => {
    res.json({ forecast: await components.forecast.getForecast(req.principal, rid(req)) });
  });

  // US-35: today's totals per dish for the kitchen, read only.
  router.get('/kitchen', (req, res) => res.json({ kitchen: components.kitchen.getKitchenDay(rid(req)) }));

  // US-40 / ADR-0010: bags to pack, by workplace, with what their labels show.
  router.get('/kitchen/bags', (req, res) => res.json({ packing: components.kitchen.getBags(rid(req)) }));

  // ADR-0011 / US-41: Noon Runs (staff plans a courier trip).
  router.post('/delivery-runs', validate(schemas.createDeliveryRun), (req, res) => {
    res.status(201).json({ run: components.deliveryRuns.createRun(req.principal, rid(req), req.valid) });
  });
  router.get('/delivery-runs', (req, res) => {
    res.json({ runs: components.deliveryRuns.listRuns(rid(req)) });
  });
  router.post('/delivery-runs/:runId/courier', validate(schemas.changeRunCourier), (req, res) => {
    res.json({ run: components.deliveryRuns.changeCourier(req.principal, rid(req), req.params.runId, req.valid.deliveryPersonId) });
  });

  router.get('/delivery-personnel', (req, res) => res.json({ deliveryPersonnel: rm.listDeliveryPersonnel(rid(req)) }));
  router.post('/delivery-personnel', validate(schemas.deliveryPerson), (req, res) => {
    res.status(201).json({ deliveryPerson: rm.provisionDeliveryPerson(req.principal, rid(req), req.valid) });
  });

  return router;
}

/** /organizations — workplaces and institutions (FR-04), staff and admin. */
function organizationRoutes({ components }) {
  const router = express.Router();
  const { restaurantManagement: rm } = components;
  router.use(requireRole('STAFF', 'ADMIN'));
  router.get('/', (_req, res) => res.json({ organizations: rm.listOrganizations() }));
  router.post('/', validate(schemas.organization), (req, res) => {
    res.status(201).json({ organization: rm.createOrganization(req.principal, req.valid) });
  });
  return router;
}

module.exports = { staffRoutes, organizationRoutes };
