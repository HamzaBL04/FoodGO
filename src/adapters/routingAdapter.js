'use strict';

const { haversineKm, estimateEtaMinutes } = require('../domain/geo');

/**
 * Routing adapter (Adapter pattern, SDD §7.1.2): the only place that computes
 * a route/ETA. Offline by default — haversine distance with a road-detour
 * factor, no network calls, no keys, no external service (NFR-12).
 *
 * An OSRM base URL can be supplied via FOODGO_OSRM_URL (for example the free
 * FOSSGIS car service https://routing.openstreetmap.de/routed-car/route/v1).
 * Calls are server-side only, throttled to respect that service's 1 req/s
 * policy, and any failure falls back to the offline estimate.
 */
function createRoutingAdapter({ osrmUrl = '', fetchImpl = globalThis.fetch, logger = console, minIntervalMs = 1100 } = {}) {
  let lastCall = 0;

  function offline(from, to) {
    const distanceKm = haversineKm(from, to);
    return {
      distanceKm: distanceKm === null ? null : round1(distanceKm),
      durationMinutes: estimateEtaMinutes(distanceKm),
      source: 'offline',
    };
  }

  async function route(from, to) {
    const fallback = offline(from, to);
    if (!osrmUrl || fallback.distanceKm === null) return fallback;

    try {
      const wait = Math.max(0, minIntervalMs - (Date.now() - lastCall));
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      lastCall = Date.now();
      const base = osrmUrl.replace(/\/$/, '');
      const url = `${base}/${from.lng},${from.lat};${to.lng},${to.lat}?overview=false&steps=false`;
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(2500) });
      if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
      const data = await res.json();
      const chosen = (data.routes || []).find((r) => r.distance && r.duration);
      if (!chosen) throw new Error('OSRM returned no route');
      return {
        distanceKm: round1(chosen.distance / 1000),
        durationMinutes: Math.max(2, Math.ceil(chosen.duration / 60)),
        source: 'osrm',
      };
    } catch (err) {
      logger.warn?.(`[routing] OSRM unavailable, using offline estimate: ${err.message}`);
      return fallback;
    }
  }

  return { name: osrmUrl ? 'osrm' : 'offline', enabled: Boolean(osrmUrl), route };
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

module.exports = { createRoutingAdapter };
