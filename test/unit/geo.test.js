'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isInServiceArea, assertCoordinates, haversineKm, estimateEtaMinutes, MAP_CENTER,
} = require('../../src/domain/geo');
const { buildRoadGraph, findRoadRoute } = require('../../src/domain/roadGraph');
const { createRoutingAdapter } = require('../../src/adapters/routingAdapter');

const LAC3 = { lat: 36.8390, lng: 10.2983 };
const KRAM = { lat: 36.8318, lng: 10.3062 };

test('ADR-0009 / BR-17: coordinates are valid only inside Lac 3 / ZI Le Kram', () => {
  assert.equal(isInServiceArea(LAC3.lat, LAC3.lng), true);
  assert.equal(isInServiceArea(KRAM.lat, KRAM.lng), true);
  assert.equal(isInServiceArea(MAP_CENTER.lat, MAP_CENTER.lng), true);
  assert.equal(isInServiceArea(36.8072, 10.1865), false, 'central Tunis');
  assert.equal(isInServiceArea(36.9, 10.3), false, 'north of the area');
  assert.equal(isInServiceArea('36.83', 10.3), false, 'strings are not coordinates');
  assert.equal(isInServiceArea(NaN, 10.3), false);
  assert.throws(() => assertCoordinates(34.0, 9.0), (err) => err.code === 'VAL-001');
  assert.deepEqual(assertCoordinates(36.83051234, 10.30151234), { lat: 36.830512, lng: 10.301512 });
});

test('ADR-0009: haversine distance and ETA use a road detour and a minimum', () => {
  assert.equal(haversineKm(LAC3, LAC3), 0);
  const km = haversineKm(LAC3, KRAM);
  assert.ok(km > 1 && km < 1.2, `expected ~1.1 km, got ${km}`);
  assert.equal(estimateEtaMinutes(4.4), 16);
  assert.equal(estimateEtaMinutes(null), null);
  assert.equal(estimateEtaMinutes(0), 2, 'minimum ETA is 2 minutes');
});

test('ADR-0009 / NFR-12: the default route follows real roads with no network call', async () => {
  let called = false;
  const adapter = createRoutingAdapter({ fetchImpl: () => { called = true; } });
  const result = await adapter.route(LAC3, KRAM);
  assert.equal(called, false);
  assert.equal(result.source, 'roads');
  assert.ok(result.distanceKm > haversineKm(LAC3, KRAM), 'roads are longer than a straight line');
  assert.ok(result.path.length > 10);
  assert.equal(adapter.localEtaMinutes(LAC3, KRAM), result.durationMinutes);
});

test('ADR-0009: far from any known road, the route is a straight-line guess without a path', async () => {
  const lake = { lat: 36.8210, lng: 10.2810 };
  const result = await createRoutingAdapter().route(lake, KRAM);
  assert.equal(result.source, 'offline');
  assert.equal(result.path, null);
  assert.ok(result.durationMinutes >= 2);
});

test('ADR-0009: the shortest way respects one-way roads and dead ends', () => {
  // A square A-B-C-D (about 100 m a side); A to B is one-way, E is not connected.
  const roads = {
    nodes: [[36830000, 10300000], [36830000, 10301000], [36831000, 10301000], [36831000, 10300000], [36840000, 10310000], [36840100, 10310000]],
    ways: [['tertiary', 1, [0, 1]], ['tertiary', 0, [1, 2, 3, 0]], ['tertiary', 0, [4, 5]]],
  };
  const graph = buildRoadGraph(roads);
  const at = (i) => ({ lat: roads.nodes[i][0] / 1e6, lng: roads.nodes[i][1] / 1e6 });
  const there = findRoadRoute(graph, at(0), at(1));
  const back = findRoadRoute(graph, at(1), at(0));
  assert.ok(there.distanceKm < 0.1);
  assert.ok(back.distanceKm > 0.28, 'must drive around the block');
  assert.equal(findRoadRoute(graph, at(0), at(4)), null, 'no road joins them');
});

test('ADR-0009: optional OSRM returns a road route and falls back on failure', async () => {
  const ok = createRoutingAdapter({
    osrmUrl: 'https://routing.openstreetmap.de/routed-car/route/v1',
    minIntervalMs: 0,
    logger: { warn: () => {} },
    fetchImpl: async (url) => {
      assert.match(url, /^https:\/\/routing\.openstreetmap\.de\/routed-car\/route\/v1\/10\.2983,36\.839;10\.3062,36\.8318/);
      return { ok: true, json: async () => ({ routes: [{ distance: 6200, duration: 900, geometry: { coordinates: [[10.2983, 36.839], [10.3062, 36.8318]] } }] }) };
    },
  });
  const routed = await ok.route(LAC3, KRAM);
  assert.deepEqual(routed, { distanceKm: 6.2, durationMinutes: 15, path: [[36.839, 10.2983], [36.8318, 10.3062]], source: 'osrm' });

  const failing = createRoutingAdapter({
    osrmUrl: 'https://routing.openstreetmap.de/routed-car/route/v1',
    minIntervalMs: 0,
    logger: { warn: () => {} },
    fetchImpl: async () => { throw new Error('network down'); },
  });
  const fallback = await failing.route(LAC3, KRAM);
  assert.equal(fallback.source, 'roads');
  assert.ok(fallback.durationMinutes > 0);
});
