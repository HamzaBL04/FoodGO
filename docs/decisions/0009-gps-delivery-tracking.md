# 9. Live GPS delivery tracking and customer ETA

- **Status:** PROPOSED by Ali Chamakh on 22 Dec 2026. **Hamza Ben Labiedh's sign-off is pending** (the team decision on GPS tracking is still marked UNRESOLVED in `AI_CONTEXT.md`). Implemented on branch `feat/gps-live-delivery` so the team can review a working proposal; do not treat it as accepted until Hamza confirms.
- **Date:** 2026-12-22

## Context

The specification leaves GPS tracking unresolved (§19, Q-37 / "GPS tracking" in `AI_CONTEXT.md`). Today a customer sees order status via SSE (`OrderStatusChanged`, `DeliveryStatusChanged`), but once the courier leaves the restaurant they cannot see where the delivery is or when to expect it. The service area is one small zone, Lac 3 / Zone Industrielle Le Kram (ADR-0007), so a live map is both useful and easy to bound geographically.

The course project must run with **no paid API key, no sign-up and no credit card** (NFR-12), so a Google Maps API is out of the question. Privacy is also a hard rule: BR-15 forbids one customer seeing another customer's data, and the platform stores no courier equipment or employment data (BR-06, BR-07).

## Decision

| Question | Rule |
|---|---|
| Map tiles and renderer | MapLibre GL JS v6 (BSD-3-Clause), **self-hosted** in `src/public/vendor/` (no CDN, no build step), using OpenFreeMap's free Positron style `https://tiles.openfreemap.org/styles/positron`. Attribution `© OpenMapTiles · © OpenStreetMap contributors` is shown on the map and in the UI. No key, sign-up, credit card or quota. |
| Routing / ETA | Offline by default: great-circle distance (`haversineKm` in `src/domain/geo.js`) with a 1.3 road-detour factor at 22 km/h, minimum 2 minutes. Optional free FOSSGIS OSRM (`https://routing.openstreetmap.de/routed-car/route/v1`) enabled only via `FOODGO_OSRM_URL`, called server-side, throttled to ≤ 1 request/second, with a 2.5 s timeout and automatic fallback to the offline estimate. |
| Where coordinates come from | Restaurants and workplaces get approximate coordinates in migration 005 (demo data in `src/db/seedData.js`). At checkout the customer may optionally share their device location; otherwise the workplace coordinates are used. The order **snapshots** its destination (D-04), so a later profile change cannot move a live delivery. |
| Live courier location | Opt-in from the courier page while an assignment is `STARTED` (OUT_FOR_DELIVERY): `navigator.geolocation.watchPosition` posts to `POST /api/v1/delivery/assignments/:assignmentId/location`. Server rejects pings outside the service-area bounding box (`36.78–36.85 N, 10.15–10.28 E`), throttles to one per 4 seconds per assignment, caps HTTP calls at 60/min, and deletes pings older than 2 hours, for finished deliveries too (checked at start-up, every 10 minutes and on each new ping). Pings belong to `delivery_location_ping` and are keyed to the **assignment**, never to the customer. |
| Who sees what (BR-15) | `GET /api/v1/customer/orders/:orderId/tracking` only for the customer who owns the order; `GET /api/v1/restaurants/:restaurantId/orders/:orderId/tracking` for staff of that restaurant; `GET /api/v1/delivery/assignments/:assignmentId/tracking` for the assigned courier. No cross-customer lookup, no ping history returned to any role. SSE `DeliveryLocationUpdated` carries only `{ orderId, latitude, longitude, etaMinutes, at }` and passes through the existing `visibleTo()` BR-15 filter. |
| Security headers | Helmet CSP adds only `https://tiles.openfreemap.org` to `img-src` and `connect-src`, plus `worker-src 'self' blob:` for MapLibre's local worker. No `unsafe-inline` scripts, no remote JS. |
| Degradation | If WebGL or tile loading fails, the map box shows a text fallback with the ETA; all status notifications keep working. If a restaurant or order has no coordinates, `mapAvailable: false` and no map is shown. |

## Still open

- Hamza's approval of GPS tracking as a team decision (and of the opt-in / retention rules above).
- Whether to publish accurate workplace pins or keep the approximate ones (privacy of workplace addresses).
- Whether the 2-hour ping pruning is long enough for a complaint or audit trail.
- Whether real OSRM traffic-aware routing should be enabled in deployment (FOSSGIS fair-use policy allows low volume only).

## Consequences

- One more migration (`006_delivery_tracking.sql`), one component (`src/components/deliveryTracking.js`), one adapter (`src/adapters/routingAdapter.js`), one browser module (`src/public/js/map.js`) and 1.6 MB of vendored MapLibre assets.
- The service-area bounding box is duplicated in `src/domain/geo.js` and the migration CHECK; change both together if ADR-0007 ever expands the area.
- Customers and couriers must grant browser location permission for device-based destination / live sharing; the feature is optional and the rest of the app works without it.
