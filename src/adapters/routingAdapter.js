'use strict';

const { haversineKm, estimateEtaMinutes } = require('../domain/geo');
const { buildRoadGraph, findRoadRoute } = require('../domain/roadGraph');

let roads; // built once, on the first route
function loadRoads() {
  if (!roads) roads = buildRoadGraph(require('./data/lac3-kram-roads.json'));
  return roads;
}

/**
 * Routing adapter (Adapter pattern, SDD §7.1.2): the only place that computes
 * a route/ETA. By default it follows the real roads of the service area, from
 * an OpenStreetMap extract stored in this repository: no network call, no key,
 * and no position sent to anyone (NFR-12, ADR-0009). When a point is too far
 * from a known road it falls back to a straight-line estimate without a path.
 *
 * An OSRM base URL can be supplied via FOODGO_OSRM_URL (for example the free
 * FOSSGIS car service https://routing.openstreetmap.de/routed-car/route/v1).
 * That service then receives the exact start and end positions. Calls are
 * server-side only, throttled to its 1 req/s policy, and any failure falls
 * back to the local route.
 */
function createRoutingAdapter({ osrmUrl = '', fetchImpl = globalThis.fetch, logger = console, minIntervalMs = 1100 } = {}) {
  let lastCall = 0;

  function local(from, to) {
    const straightKm = haversineKm(from, to);
    const road = straightKm === null ? null : findRoadRoute(loadRoads(), from, to);
    if (road) {
      return {
        distanceKm: round1(road.distanceKm),
        durationMinutes: estimateEtaMinutes(road.distanceKm, { detour: 1 }), // real road length, no detour factor
        path: road.path,
        source: 'roads',
      };
    }
    return {
      distanceKm: straightKm === null ? null : round1(straightKm),
      durationMinutes: estimateEtaMinutes(straightKm),
      path: null,
      source: 'offline',
    };
  }

  async function askOsrm(from, to) {
    const wait = Math.max(0, minIntervalMs - (Date.now() - lastCall));
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastCall = Date.now();
    const base = osrmUrl.replace(/\/$/, '');
    const url = `${base}/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson&steps=false`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
    const data = await res.json();
    const chosen = (data.routes || []).find((r) => r.distance && r.duration);
    if (!chosen) throw new Error('OSRM returned no route');
    return {
      distanceKm: round1(chosen.distance / 1000),
      durationMinutes: Math.max(2, Math.ceil(chosen.duration / 60)),
      path: chosen.geometry ? chosen.geometry.coordinates.map(([lng, lat]) => [lat, lng]) : null,
      source: 'osrm',
    };
  }

  async function route(from, to) {
    const fallback = local(from, to);
    if (!osrmUrl || fallback.distanceKm === null) return fallback;
    try {
      return await askOsrm(from, to);
    } catch (err) {
      logger.warn?.(`[routing] OSRM unavailable, using the local route: ${err.message}`);
      return fallback;
    }
  }

  /** Immediate ETA without any network call, used for each courier ping. */
  const localEtaMinutes = (from, to) => local(from, to).durationMinutes;

  return { name: osrmUrl ? 'osrm' : 'roads', enabled: Boolean(osrmUrl), route, localEtaMinutes };
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

module.exports = { createRoutingAdapter };
