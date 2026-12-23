// ADR-0009: shared delivery map (MapLibre GL JS v6, self-hosted in /vendor;
// OpenFreeMap Positron tiles, no API key). Shows the restaurant, destination,
// live courier pin and the way still to go, plus an ETA badge.

const ROUTE_SOURCE = 'foodgo-route';

let maplibrePromise;
function loadMapLibre() {
  // Lazy import so a missing/broken vendor file never breaks the whole page.
  // MapLibre v6 ESM exports named symbols (no default export).
  if (!maplibrePromise) maplibrePromise = import('/vendor/maplibre-gl.mjs');
  return maplibrePromise;
}

/** The way still to go: along the roads, or a straight guess when none is known. */
function routePoints({ path, courier, origin, destination }) {
  if (path?.length >= 2) return path.map(([lat, lng]) => [lng, lat]);
  return [courier || origin, destination].filter(Boolean).map((p) => [p.lng, p.lat]);
}

function lineFeature(tracking) {
  const coordinates = routePoints(tracking);
  return {
    type: 'FeatureCollection',
    features: coordinates.length >= 2
      ? [{ type: 'Feature', properties: { road: Boolean(tracking.path) }, geometry: { type: 'LineString', coordinates } }]
      : [],
  };
}

function pin(className, label, text) {
  const el = document.createElement('div');
  const base = className.split(' ')[0];
  el.className = `map-pin ${className} pin-${base}`;
  el.title = label || '';
  el.setAttribute('aria-label', label || 'Location');
  if (text) {
    el.textContent = String(text);
    el.classList.add('has-text');
  }
  return el;
}

function fallback(container, tracking) {
  if (!container) return;
  container.innerHTML = `<div class="map-fallback">
    <strong>Live map unavailable</strong>
    <p>We could not load the map here. Your order is still tracked normally and you will see status updates as they happen.</p>
    ${tracking?.etaMinutes ? `<p>Estimated arrival: about ${tracking.etaMinutes} min.</p>` : ''}
    <small>${tracking?.attribution || '© OpenMapTiles · © OpenStreetMap contributors'}</small>
  </div>`;
}

function mountMarkers(lib, map, tracking) {
  const { Marker } = lib;
  const pins = {
    origin: new Marker({ element: pin('pin-origin', tracking.origin?.label || 'Restaurant') }),
    destination: new Marker({ element: pin('pin-destination', tracking.destination?.label || 'Destination') }),
    courier: new Marker({ element: pin('pin-courier', 'Delivery person') }),
  };
  const added = { origin: false, destination: false, courier: false };
  function place(key, point) {
    if (!point) return;
    pins[key].setLngLat([point.lng, point.lat]);
    if (!added[key]) {
      pins[key].addTo(map);
      added[key] = true;
    }
  }
  place('origin', tracking.origin);
  place('destination', tracking.destination);
  place('courier', tracking.courier);
  return place;
}

/**
 * Mounts a tracking map in `container`. Returns { update, destroy }; `update`
 * accepts a new tracking payload (from GET /tracking or an SSE location event).
 * The map loads asynchronously so callers do not need to await.
 */
export function createDeliveryMap(container, tracking) {
  if (!container || !tracking?.mapAvailable) {
    fallback(container, tracking);
    return { update() {}, destroy() {} };
  }

  let destroyed = false;
  let map = null;
  let place = null;
  let styleReady = false;
  let current = tracking;

  const paintRoute = () => {
    if (!styleReady || !map || !map.getSource(ROUTE_SOURCE)) return;
    map.getSource(ROUTE_SOURCE).setData(lineFeature(current));
  };

  const handle = {
    update(next) {
      current = next;
      if (!next?.mapAvailable) return;
      if (place) {
        place('origin', next.origin);
        place('destination', next.destination);
        place('courier', next.courier);
      }
      paintRoute();
    },
    destroy() {
      destroyed = true;
      if (map) {
        map.remove();
        map = null;
      }
    },
  };

  (async () => {
    let lib;
    try {
      lib = await loadMapLibre();
    } catch {
      if (!destroyed) fallback(container, current);
      return;
    }
    if (destroyed) return;
    const { Map, NavigationControl, LngLatBounds } = lib;
    if (typeof Map !== 'function') {
      fallback(container, current);
      return;
    }
    try {
      map = new Map({
        container,
        style: current.tileStyle,
        center: [current.center.lng, current.center.lat],
        zoom: current.center.zoom,
        attributionControl: { compact: true },
      });
    } catch {
      if (!destroyed) fallback(container, current);
      return;
    }
    if (destroyed) {
      map.remove();
      map = null;
      return;
    }
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
    place = mountMarkers(lib, map, current);

    map.on('load', () => {
      if (!map) return;
      map.addSource(ROUTE_SOURCE, { type: 'geojson', data: lineFeature(current) });
      const paint = { 'line-color': '#c2410c', 'line-width': 4, 'line-opacity': 0.9 };
      const layout = { 'line-join': 'round', 'line-cap': 'round' };
      map.addLayer({ id: 'foodgo-route-road', type: 'line', source: ROUTE_SOURCE, filter: ['get', 'road'], layout, paint });
      // Dashed: a straight guess, so nobody reads it as a real way through the streets.
      map.addLayer({
        id: 'foodgo-route-guess', type: 'line', source: ROUTE_SOURCE, filter: ['!', ['get', 'road']],
        paint: { ...paint, 'line-dasharray': [1.5, 1.5] },
      });
      styleReady = true;
    });

    function fit() {
      if (!map) return;
      const coords = [current.origin, current.courier, current.destination].filter(Boolean);
      if (coords.length < 2) return;
      const bounds = new LngLatBounds();
      for (const c of coords) bounds.extend([c.lng, c.lat]);
      for (const p of routePoints(current)) bounds.extend(p);
      map.fitBounds(bounds, { padding: 55, maxZoom: 15, duration: 600 });
    }
    if (current.origin && current.destination) setTimeout(fit, 120);
  })();

  return handle;
}

/** Formats the ETA badge shown next to a delivery map. */
export function etaBadge(tracking) {
  if (!tracking?.etaMinutes) return '';
  const label = tracking.live ? 'Live ETA' : 'Estimated ETA';
  const source = tracking.path ? 'Road route' : 'Straight-line guess';
  return `<span class="eta-badge" role="status"><strong>${tracking.etaMinutes} min</strong> ${label}<small> · ${source}</small></span>`;
}
