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

  function stopInfoForOrder(orderId) {
    const info = repos.orders.findRunStopInfoForOrder(orderId);
    if (!info) return null;
    const assignments = repos.orders.listAssignmentsForRun(
      // run rows are restaurant-scoped; resolve via tracking context
      repos.orders.findTrackingContext(orderId)?.restaurantId,
      info.runId,
    );
    const stops = new Map();
    for (const a of assignments) {
      if (!stops.has(a.stopNumber)) stops.set(a.stopNumber, []);
      stops.get(a.stopNumber).push(a);
    }
    const ordered = [...stops.entries()].sort((a,b)=>a[0]-b[0]);
    const current = ordered.find(([, bags]) => !bags.every((b) => b.status === 'COMPLETED' || b.status === 'FAILED'));
    return { number: info.stopNumber, total: info.totalStops, isCurrent: Boolean(current && current[0] === info.stopNumber), runId: info.runId };
  }

  /** The tracking view for one order: endpoints, live courier pin and ETA. */
  async function getTracking(principal, orderId) {
    const ctx = authorize(principal, orderId);
    const origin = point(ctx.restaurantLat, ctx.restaurantLng, ctx.restaurantName);
    const destinationLabel = principal.role === 'CUSTOMER' && ctx.destinationSource === 'CUSTOMER_DEVICE'
      ? 'Your location' : ctx.organizationName;
    const destination = point(ctx.destinationLat, ctx.destinationLng, destinationLabel);
    const stop = stopInfoForOrder(orderId);
    let courier = courierView(ctx);
    const from = courier || origin;
    let routed = from && destination
      ? await routing.route({ lat: from.lat, lng: from.lng }, { lat: destination.lat, lng: destination.lng })
      : { distanceKm: null, durationMinutes: null, path: null, source: 'offline' };

    // ADR-0011 / US-43: a customer sees live position/ETA only when their stop is next/current.
    if (principal.role === 'CUSTOMER' && stop && !stop.isCurrent) {
      courier = null;
      routed = { distanceKm: null, durationMinutes: null, path: null, source: 'offline' };
    }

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
      stop: stop ? { number: stop.number, total: stop.total, isCurrent: stop.isCurrent } : null,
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
    // ADR-0011: a bag in a run must use the run location route so stop privacy applies.
    if (assignment.runId) {
      throw new AppError('DEL-001', 'This order is part of a Noon Run. Share location from the run');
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
   * ADR-0011: record one courier ping for the current stop of a run.
   * Only the run's own courier, only after start, only for bags still on the way
   * at the CURRENT stop. Later stops receive no position.
   */
  function recordRunPing(principal, runId, { latitude, longitude, accuracyMeters } = {}) {
    if (!principal || principal.role !== 'DELIVERY') {
      throw new AppError('AUTH-002', 'Only the assigned courier can share a location');
    }
    const run = repos.orders.findRun(principal.restaurantId, runId);
    if (!run || run.deliveryPersonId !== principal.subjectId) {
      throw new AppError('NOT-FOUND', 'Run not found');
    }
    if (!run.startedAt) {
      throw new AppError('DEL-001', 'Live location can only be shared after the run starts');
    }
    const coords = assertCoordinates(latitude, longitude);
    const now = clock.now();
    const at = now.toISOString();
    const assignments = repos.orders.listAssignmentsForRun(principal.restaurantId, runId);
    const stops = new Map();
    for (const a of assignments) {
      if (!stops.has(a.stopNumber)) stops.set(a.stopNumber, []);
      stops.get(a.stopNumber).push(a);
    }
    const ordered = [...stops.entries()].sort((a,b)=>a[0]-b[0]);
    const current = ordered.find(([, bags]) => !bags.every((b) => b.status === 'COMPLETED' || b.status === 'FAILED'));
    if (!current) return { recorded: false, at };
    const currentBags = current[1].filter((b) => b.status === 'STARTED');
    let recorded = false;
    let lastAt = at;
    for (const bag of currentBags) {
      const previous = repos.orders.findLatestPing(bag.assignmentId);
      if (previous && now.getTime() - new Date(previous.recordedAt).getTime() < MIN_PING_INTERVAL_MS) {
        lastAt = previous.recordedAt;
        continue;
      }
      const accuracy = typeof accuracyMeters === 'number' && Number.isFinite(accuracyMeters)
        ? Math.min(5000, Math.max(0, Math.round(accuracyMeters))) : null;
      repos.orders.insertPing({
        pingId: newId('ping'),
        assignmentId: bag.assignmentId,
        deliveryPersonId: principal.subjectId,
        latitude: coords.lat,
        longitude: coords.lng,
        accuracyMeters: accuracy,
        recordedAt: at,
      });
      recorded = true;
      const ctx = repos.orders.findTrackingContext(bag.orderId);
      const destination = point(ctx.destinationLat, ctx.destinationLng, null);
      const etaMinutes = routing.localEtaMinutes(coords, destination);
      notifications.publish(EVENTS.DELIVERY_LOCATION_UPDATED, {
        orderId: bag.orderId,
        restaurantId: bag.restaurantId,
        customerId: ctx.customerId,
        deliveryPersonId: principal.subjectId,
        latitude: coords.lat,
        longitude: coords.lng,
        etaMinutes,
        at,
        runId,
        stopNumber: current[0],
      });
    }
    if (recorded) pruneOldPings();
    return { recorded, latitude: coords.lat, longitude: coords.lng, at: recorded ? at : lastAt, stopNumber: current[0] };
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

  async function getRunTracking(principal, runId) {
    if (!principal || principal.role !== 'DELIVERY') throw new AppError('AUTH-002', 'Not allowed');
    const run = repos.orders.findRun(principal.restaurantId, runId);
    if (!run || run.deliveryPersonId !== principal.subjectId) throw new AppError('NOT-FOUND', 'Run not found');
    const assignments = repos.orders.listAssignmentsForRun(principal.restaurantId, runId);
    if (!assignments.length) throw new AppError('NOT-FOUND', 'Run not found');
    const ctx = repos.orders.findTrackingContext(assignments[0].orderId);
    const origin = point(ctx.restaurantLat, ctx.restaurantLng, ctx.restaurantName);
    const stopsMap = new Map();
    for (const a of assignments) {
      if (!stopsMap.has(a.stopNumber)) stopsMap.set(a.stopNumber, []);
      stopsMap.get(a.stopNumber).push(a);
    }
    const ordered = [...stopsMap.entries()].sort((a,b)=>a[0]-b[0]);
    const current = ordered.find(([, bags]) => !bags.every((b)=>b.status==='COMPLETED'||b.status==='FAILED'));
    const currentStopNumber = current ? current[0] : null;
    const stops = ordered.map(([number, bags]) => ({
      number,
      label: bags[0].organizationName,
      lat: bags[0].organizationLat ?? null,
      lng: bags[0].organizationLng ?? null,
      isCurrent: number === currentStopNumber,
      done: bags.every((b)=>b.status==='COMPLETED'||b.status==='FAILED'),
    }));
    // courier position: latest ping from any started assignment in current stop
    let courier = null;
    if (current) {
      for (const bag of current[1]) {
        const p = repos.orders.findLatestPing(bag.assignmentId);
        if (p && (!courier || p.recordedAt > courier.at)) courier = { lat: p.latitude, lng: p.longitude, at: p.recordedAt };
      }
    }
    const destination = current ? stops.find(s=>s.number===currentStopNumber) : null;
    const destPoint = destination && hasCoordinates({ lat: destination.lat, lng: destination.lng }) ? { lat: destination.lat, lng: destination.lng } : null;
    const from = courier || origin;
    const routed = from && destPoint ? await routing.route({ lat: from.lat, lng: from.lng }, destPoint) : { distanceKm: null, durationMinutes: null, path: null, source: 'offline' };
    return {
      runId,
      mapAvailable: Boolean(origin),
      center: MAP_CENTER,
      tileStyle: TILE_STYLE,
      attribution: ATTRIBUTION,
      origin,
      courier,
      stops,
      currentStop: currentStopNumber,
      destination: destPoint ? { ...destPoint, label: destination.label } : null,
      path: routed.path,
      etaMinutes: routed.durationMinutes,
      distanceKm: routed.distanceKm,
      routeSource: routed.source,
      live: Boolean(courier),
    };
  }

  return { getTracking, recordPing, recordRunPing, pruneOldPings, getRunTracking };
}

module.exports = { createDeliveryTracking, MIN_PING_INTERVAL_MS, PING_RETENTION_HOURS };
