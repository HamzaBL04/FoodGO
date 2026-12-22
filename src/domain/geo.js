'use strict';

const { AppError } = require('./errors');

/**
 * ADR-0009: geographic helpers for live delivery tracking.
 *
 * FoodGO serves one small area, Lac 3 / Zone Industrielle Le Kram (FR-32,
 * BR-17, ADR-0007). Keeping the bounding box narrow means a courier's phone
 * cannot publish a location from elsewhere by accident (or by testing the API),
 * and the map opens centred on the service area.
 */
const SERVICE_AREA_BOUNDS = Object.freeze({
  minLat: 36.82,
  maxLat: 36.85,
  minLng: 10.28,
  maxLng: 10.32,
});

// Approximate centre of Lac 3 / Zone Industrielle Le Kram, Tunis.
const MAP_CENTER = Object.freeze({ lat: 36.835, lng: 10.303, zoom: 14 });

const TILE_STYLE = 'https://tiles.openfreemap.org/styles/positron';
const ATTRIBUTION = '© OpenMapTiles · © OpenStreetMap contributors';

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/** True when a coordinate pair is both valid and inside the service area. */
function isInServiceArea(lat, lng) {
  return isFiniteNumber(lat) && isFiniteNumber(lng)
    && lat >= SERVICE_AREA_BOUNDS.minLat && lat <= SERVICE_AREA_BOUNDS.maxLat
    && lng >= SERVICE_AREA_BOUNDS.minLng && lng <= SERVICE_AREA_BOUNDS.maxLng;
}

/** Throws VAL-001 when a location is missing, malformed or outside the area. */
function assertCoordinates(lat, lng) {
  if (!isInServiceArea(lat, lng)) {
    throw new AppError('VAL-001', 'Location must be inside Lac 3 / Zone Industrielle Le Kram');
  }
  return { lat: round(lat), lng: round(lng) };
}

function round(n) {
  return Math.round(n * 1e6) / 1e6;
}

function hasCoordinates(point) {
  return Boolean(point) && isInServiceArea(point.lat, point.lng);
}

/** Great-circle distance in kilometres (fallback when no road is near). */
function haversineKm(from, to) {
  if (!hasCoordinates(from) || !hasCoordinates(to)) return null;
  const rad = Math.PI / 180;
  const dLat = (to.lat - from.lat) * rad;
  const dLng = (to.lng - from.lng) * rad;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(from.lat * rad) * Math.cos(to.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(a));
}

/** A simple road-adjusted ETA: straight-line distance × 1.3 at 22 km/h, min 2 min. */
function estimateEtaMinutes(distanceKm, { detour = 1.3, speedKmh = 22 } = {}) {
  if (distanceKm === null || distanceKm === undefined) return null;
  return Math.max(2, Math.ceil((distanceKm * detour / speedKmh) * 60));
}

module.exports = {
  SERVICE_AREA_BOUNDS, MAP_CENTER, TILE_STYLE, ATTRIBUTION,
  isInServiceArea, assertCoordinates, hasCoordinates, haversineKm, estimateEtaMinutes, round,
};
