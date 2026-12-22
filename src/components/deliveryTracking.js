'use strict';

const { AppError } = require('../domain/errors');
const { newId } = require('../domain/ids');
const {
  MAP_CENTER, TILE_STYLE, ATTRIBUTION,
  assertCoordinates, hasCoordinates,
} = require('../domain/geo');
const { EVENTS } = require('./notificationComponent');

const MIN_PING_INTERVAL_MS = 4000;
const PING_RETENTION_HOURS = 2;

/**
 * Delivery Tracking component (ADR-0009). Owns the live courier location and
 * the tracking view. Strictly BR-15-scoped: a customer sees only their own
 * order, staff only their own restaurant, a courier only their own assignment,
 * and nobody receives a history of coordinates — only the current position.
 */
function createDeliveryTracking({ repos, clock, notifications, routing }) {
  function point(lat, lng, label) {
    return hasCoordinates({ lat, lng }) ? { lat, lng, label } : null;
  }

  /** BR-15 / constraint 3: every read starts with an ownership check. */
  function ownsOrder(principal, orderId) {
    if (principal.role === 'CUSTOMER') {
      return Boolean(repos.orders.findForCustomer(principal.subjectId, orderId));
    }
    if (principal.role === 'STAFF') {
      return Boolean(repos.orders.findForRestaurant(principal.restaurantId, orderId));
    }
    if (principal.role === 'DELIVERY') {
      const assignment = repos.orders.findAssignmentForOrder(orderId);
      return Boolean(assignment && assignment.deliveryPersonId === principal.subjectId
        && assignment.restaurantId === principal.restaurantId);
    }
    return false; // ADMIN has no delivery tracking view (BR-15)
  }

  function authorize(principal, orderId) {
    if (!principal || !ownsOrder(principal, orderId)) {
      throw new AppError('AUTH-002', 'You cannot view this delivery');
    }
    const ctx = repos.orders.findTrackingContext(orderId);
    if (!ctx) throw new AppError('NOT-FOUND', 'Order not found');
    return ctx;
  }

  function courierView(ctx) {
    if (ctx.assignmentStatus !== 'STARTED') return null;
    const ping = repos.orders.findLatestPing(ctx.assignmentId);
    if (!ping) return null;
    return {
      lat: ping.latitude,
      lng: ping.longitude,
      accuracyMeters: ping.accuracyM ?? null,
      at: ping.recordedAt,
    };
  }

  /** The tracking view for one order: endpoints, live courier pin and ETA. */
  async function getTracking(principal, orderId) {
    const ctx = authorize(principal, orderId);
    const origin = point(ctx.restaurantLat, ctx.restaurantLng, ctx.restaurantName);
    const destinationLabel = principal.role === 'CUSTOMER' && ctx.destinationSource === 'CUSTOMER_DEVICE'
      ? 'Your location' : ctx.organizationName;
    const destination = point(ctx.destinationLat, ctx.destinationLng, destinationLabel);
    const courier = courierView(ctx);
    const from = courier || origin;
    const routed = from && destination
      ? await routing.route({ lat: from.lat, lng: from.lng }, { lat: destination.lat, lng: destination.lng })
      : { distanceKm: null, durationMinutes: null, path: null, source: 'offline' };

    return {
      orderId: ctx.orderId,
      status: ctx.orderStatus,
      live: Boolean(courier && ctx.orderStatus === 'OUT_FOR_DELIVERY'),
      mapAvailable: Boolean(origin && destination),
      center: MAP_CENTER,
      tileStyle: TILE_STYLE,
      attribution: ATTRIBUTION,
      origin,
      destination,
      courier,
      distanceKm: routed.distanceKm,
      etaMinutes: routed.durationMinutes,
      routeSource: routed.source,
      path: routed.path, // [lat, lng] points along the road, null if unknown
    };
  }

  /**
   * Records one courier ping. Only the assigned delivery person, only while
   * the delivery is OUT_FOR_DELIVERY, and only inside the service area.
   * D-08: the SSE event is published after the write.
   */
  function recordPing(principal, assignmentId, { latitude, longitude, accuracyMeters } = {}) {
    if (!principal || principal.role !== 'DELIVERY') {
      throw new AppError('AUTH-002', 'Only the assigned courier can share a location');
    }
    const assignment = repos.orders.findAssignmentForPerson(
      principal.restaurantId, principal.subjectId, assignmentId,
    );
    if (!assignment) throw new AppError('AUTH-002', 'This assignment is not yours');
    if (assignment.status !== 'STARTED') {
      throw new AppError('DEL-001', 'Live location can only be shared while on the way');
    }
    const coords = assertCoordinates(latitude, longitude);
    const now = clock.now();
    const at = now.toISOString();
    const previous = repos.orders.findLatestPing(assignmentId);
    if (previous && now.getTime() - new Date(previous.recordedAt).getTime() < MIN_PING_INTERVAL_MS) {
      return { recorded: false, at: previous.recordedAt };
    }

    const ctx = repos.orders.findTrackingContext(assignment.orderId);
    const accuracy = typeof accuracyMeters === 'number' && Number.isFinite(accuracyMeters)
      ? Math.min(5000, Math.max(0, Math.round(accuracyMeters))) : null;
    repos.orders.insertPing({
      pingId: newId('ping'),
      assignmentId,
      deliveryPersonId: principal.subjectId,
      latitude: coords.lat,
      longitude: coords.lng,
      accuracyMeters: accuracy,
      recordedAt: at,
    });
    pruneOldPings();

    const destination = point(ctx.destinationLat, ctx.destinationLng, null);
    const etaMinutes = routing.localEtaMinutes(coords, destination);
    notifications.publish(EVENTS.DELIVERY_LOCATION_UPDATED, {
      orderId: assignment.orderId,
      restaurantId: assignment.restaurantId,
      customerId: ctx.customerId,
      deliveryPersonId: assignment.deliveryPersonId,
      latitude: coords.lat,
      longitude: coords.lng,
      etaMinutes,
      at,
    });
    return { recorded: true, latitude: coords.lat, longitude: coords.lng, accuracyMeters: accuracy, etaMinutes, at };
  }

  /**
   * Deletes every ping older than the retention limit (ADR-0009, NFR-03).
   * server.js also calls this on a timer: a finished delivery sends no more
   * pings, so without it the courier's last positions would stay forever.
   */
  function pruneOldPings() {
    const limit = new Date(clock.now().getTime() - PING_RETENTION_HOURS * 3600 * 1000);
    return repos.orders.prunePings(limit.toISOString());
  }

  return { getTracking, recordPing, pruneOldPings };
}

module.exports = { createDeliveryTracking, MIN_PING_INTERVAL_MS, PING_RETENTION_HOURS };
