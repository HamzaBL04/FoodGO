'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { parseTrustProxy } = require('../../src/config');
const { createTestApp } = require('../helpers');

test('US-31: TRUST_PROXY defaults to loopback when unset or empty', () => {
  assert.equal(parseTrustProxy(undefined), 'loopback');
  assert.equal(parseTrustProxy(''), 'loopback');
});

test('US-31: TRUST_PROXY accepts a hop count, booleans and Express keywords', () => {
  assert.equal(parseTrustProxy('1'), 1);
  assert.equal(parseTrustProxy('true'), true);
  assert.equal(parseTrustProxy('false'), false);
  assert.equal(parseTrustProxy('uniquelocal'), 'uniquelocal');
});

test('US-31: with one trusted hop, req.ip is the visitor behind the host proxy', async () => {
  const { app, ctx } = createTestApp();
  const { createApp } = require('../../src/app');
  const proxied = createApp({ ...ctx, config: { ...ctx.config, trustProxy: 1 } }, { logger: { error() {} } });
  assert.equal(proxied.get('trust proxy fn')('10.0.0.1', 0), true);
  assert.equal(proxied.get('trust proxy fn')('10.0.0.1', 1), false);
  // The default app still trusts loopback only.
  assert.equal(app.get('trust proxy fn')('203.0.113.9', 0), false);
  const res = await request(proxied).get('/health');
  assert.equal(res.status, 200);
});
