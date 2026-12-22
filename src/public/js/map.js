// ADR-0009: shared delivery map (MapLibre GL JS v6, self-hosted in /vendor;
// OpenFreeMap Positron tiles, no API key). Shows the restaurant, destination,
// live courier pin and the road/straight-line route, plus an ETA badge.

const ROUTE_SOURCE = 'foodgo-route';

let maplibrePromise;
function loadMapLibre() {
  // Lazy import so a missing/broken vendor file never breaks the whole page.
  // MapLibre v6 ESM exports named symbols (no default export).
  if (!maplibrePromise) maplibrePromise = import('/vendor/maplibre-gl.mjs');
  return maplibrePromise;
}

function lineFeature(tracking) {
  const points = [];
  if (tracking.origin) points.push([tracking.origin.lng, tracking.origin.lat]);
  if (tracking.courier) points.push([tracking.courier.lng, tracking.courier.lat]);
  if (tracking.destination) points.push([tracking.destination.lng, tracking.destination.lat]);
  return {
    type: 'FeatureCollection',
    features: points.length >= 2
      ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: points } }]
      : [],
  };
}

function pin(className, label) {
  const el = document.createElement('div');
  el.className = `map-pin ${className}`;
  el.title = label || '';
  el.setAttribute('aria-label', label || 'Location');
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
      map.addLayer({
        id: 'foodgo-route-line',
        type: 'line',
        source: ROUTE_SOURCE,
        paint: { 'line-color': '#c2410c', 'line-width': 4, 'line-opacity': 0.9 },
      });
      styleReady = true;
    });

    function fit() {
      if (!map) return;
      const coords = [current.origin, current.courier, current.destination].filter(Boolean);
      if (coords.length < 2) return;
      const bounds = new LngLatBounds();
      for (const c of coords) bounds.extend([c.lng, c.lat]);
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
  const source = tracking.routeSource === 'osrm' ? 'Road route' : 'Estimated route';
  return `<span class="eta-badge" role="status"><strong>${tracking.etaMinutes} min</strong> ${label}<small> · ${source}</small></span>`;
}
