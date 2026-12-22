'use strict';

const path = require('node:path');

// The service is operated in Tunisia; the ordering deadline is a local
// wall-clock time, so the process time zone is fixed unless overridden.
process.env.TZ = process.env.TZ || 'Africa/Tunis';

const env = process.env.NODE_ENV || 'development';

/**
 * Express "trust proxy" setting (US-31). Locally the app is reached directly,
 * so only a loopback proxy is trusted. A host such as Render puts one reverse
 * proxy in front of the app: TRUST_PROXY=1 then lets req.ip be the visitor's
 * address, so the /auth rate limit counts each visitor instead of the proxy.
 * A number means "that many hops"; any other value is passed to Express as is.
 */
function parseTrustProxy(value) {
  if (value === undefined || value === '') return 'loopback';
  if (/^\d+$/.test(value)) return Number(value);
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

const config = {
  env,
  isTest: env === 'test',
  port: Number(process.env.PORT) || 3000,
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  dbFile: process.env.FOODGO_DB || path.join(__dirname, '..', 'data', 'foodgo.db'),
  // Demo mode shows the one-time password on screen, because no real SMS
  // provider is integrated (provider selection is unresolved, Q-22 / §5.2.2).
  // Off by default in production so a forgotten variable can never expose codes.
  demoMode: process.env.FOODGO_DEMO_MODE ? process.env.FOODGO_DEMO_MODE === 'true' : env !== 'production',
  bcryptRounds: env === 'test' ? 4 : 10,
  sessionTtlHours: 12,
  otpTtlMinutes: 5,
  otpMaxAttempts: 5,
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || '',
  anthropicModel: process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5',
  // ADR-0009: optional free OSRM routing (FOSSGIS), offline haversine by default.
  osrmUrl: process.env.FOODGO_OSRM_URL || '',
};

module.exports = config;
module.exports.parseTrustProxy = parseTrustProxy;
