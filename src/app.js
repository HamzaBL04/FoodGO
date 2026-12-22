'use strict';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const swaggerUi = require('swagger-ui-express');
const YAML = require('yaml');
const cookieParser = require('cookie-parser');
const { rateLimit } = require('express-rate-limit');
const { authenticate } = require('./api/middleware');
const { notFound, errorHandler } = require('./api/errorHandler');
const { authRoutes } = require('./api/routes/authRoutes');
const { adminRoutes } = require('./api/routes/adminRoutes');
const { staffRoutes, organizationRoutes } = require('./api/routes/staffRoutes');
const { customerRoutes } = require('./api/routes/customerRoutes');
const { customerOrderRoutes, restaurantOrderRoutes, eventRoutes } = require('./api/routes/orderRoutes');
const { deliveryRoutes } = require('./api/routes/deliveryRoutes');

/**
 * Builds the Express application (Presentation layer, SDD §2.2).
 * Route handlers stay thin: validate -> call one component -> respond.
 */
function createApp(ctx, { logger = console } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', ctx.config.trustProxy ?? 'loopback'); // US-31, see config.js
  // ADR-0009: MapLibre self-hosted from /vendor, tiles from OpenFreeMap.
  // Only the tile host is added to the default helmet CSP; workers stay local.
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'img-src': ["'self'", 'data:', 'https://tiles.openfreemap.org'],
        'connect-src': ["'self'", 'https://tiles.openfreemap.org'],
        'worker-src': ["'self'", 'blob:'],
      },
    },
  }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.get('/health', (_req, res) => res.json({ status: 'ok', time: ctx.clock.now().toISOString() }));

  const api = express.Router();
  api.use(authenticate(ctx.components.auth));
  api.get('/meta', (_req, res) => res.json({ name: 'FoodGO', version: '0.1.0', demoMode: ctx.config.demoMode }));
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: ctx.config.isTest ? 10000 : 200,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'AUTH-001', message: 'Too many attempts, try again later' } },
  });
  api.use('/auth', authLimiter, authRoutes(ctx));
  api.use('/admin', adminRoutes(ctx));
  api.use('/organizations', organizationRoutes(ctx));
  api.use('/restaurants/:restaurantId/orders', restaurantOrderRoutes(ctx));
  api.use('/restaurants/:restaurantId', staffRoutes(ctx));
  api.use('/customer/orders', customerOrderRoutes(ctx));
  api.use('/customer', customerRoutes(ctx));
  api.use('/delivery', deliveryRoutes(ctx));
  api.use('/events', eventRoutes(ctx));
  app.use('/api/v1', api);

  // API documentation (OpenAPI 3) — docs/api/openapi.yaml
  const specFile = path.join(__dirname, '..', 'docs', 'api', 'openapi.yaml');
  if (fs.existsSync(specFile)) {
    const spec = YAML.parse(fs.readFileSync(specFile, 'utf8'));
    app.get('/api/openapi.json', (_req, res) => res.json(spec));
    app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(spec, { customSiteTitle: 'FoodGO API' }));
  }

  app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}

module.exports = { createApp };
