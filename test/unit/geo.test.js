'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isInServiceArea, assertCoordinates, haversineKm, estimateEtaMinutes, MAP_CENTER,
} = require('../../src/domain/geo');
const { createRoutingAdapter } = require('../../src/adapters/routingAdapter');

const LAC3 = { lat: 36.8065, lng: 10.1815 };
const KRAM = { lat: 36.8135, lng: 10.2280 };

test('ADR-0009 / BR-17: coordinates are valid only inside Lac 3 / ZI Le Kram', () => {
  assert.equal(isInServiceArea(LAC3.lat, LAC3.lng), true);
  assert.equal(isInServiceArea(KRAM.lat, KRAM.lng), true);
  assert.equal(isInServiceArea(MAP_CENTER.lat, MAP_CENTER.lng), true);
  assert.equal(isInServiceArea(36.8, 10.1), false, 'west of the area');
  assert.equal(isInServiceArea(36.9, 10.2), false, 'north of the area');
  assert.equal(isInServiceArea('36.8', 10.2), false, 'strings are not coordinates');
  assert.equal(isInServiceArea(NaN, 10.2), false);
  assert.throws(() => assertCoordinates(34.0, 9.0), (err) => err.code === 'VAL-001');
  assert.deepEqual(assertCoordinates(36.80651234, 10.18151234), { lat: 36.806512, lng: 10.181512 });
});

test('ADR-0009: haversine distance and ETA use a road detour and a minimum', () => {
  assert.equal(haversineKm(LAC3, LAC3), 0);
  const km = haversineKm(LAC3, KRAM);
  assert.ok(km > 4 && km < 5, `expected ~4.4 km, got ${km}`);
  assert.ok(estimateEtaMinutes(km) >= 15 && estimateEtaMinutes(km) <= 25);
  assert.equal(estimateEtaMinutes(null), null);
  assert.equal(estimateEtaMinutes(0), 2, 'minimum ETA is 2 minutes');
});

test('ADR-0009 / NFR-12: routing works offline with no network call', async () => {
  let called = false;
  const adapter = createRoutingAdapter({ fetchImpl: () => { called = true; } });
  const result = await adapter.route(LAC3, KRAM);
  assert.equal(called, false);
  assert.equal(result.source, 'offline');
  assert.ok(result.distanceKm > 4);
  assert.ok(result.durationMinutes > 10);
});

test('ADR-0009: optional OSRM returns a road route and falls back on failure', async () => {
  const ok = createRoutingAdapter({
    osrmUrl: 'https://routing.openstreetmap.de/routed-car/route/v1',
    minIntervalMs: 0,
    logger: { warn: () => {} },
    fetchImpl: async (url) => {
      assert.match(url, /^https:\/\/routing\.openstreetmap\.de\/routed-car\/route\/v1\/10\.1815,36\.8065;10\.228,36\.8135/);
      return { ok: true, json: async () => ({ routes: [{ distance: 6200, duration: 900 }] }) };
    },
  });
  const routed = await ok.route(LAC3, KRAM);
  assert.deepEqual(routed, { distanceKm: 6.2, durationMinutes: 15, source: 'osrm' });

  const failing = createRoutingAdapter({
    osrmUrl: 'https://routing.openstreetmap.de/routed-car/route/v1',
    minIntervalMs: 0,
    logger: { warn: () => {} },
    fetchImpl: async () => { throw new Error('network down'); },
  });
  const fallback = await failing.route(LAC3, KRAM);
  assert.equal(fallback.source, 'offline');
  assert.ok(fallback.durationMinutes > 0);
});
