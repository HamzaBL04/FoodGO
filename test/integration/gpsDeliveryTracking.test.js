'use strict';

const { createTestApp, signIn, signInCustomer, DEMO_ACCOUNTS } = require('../helpers');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { openDatabase } = require('../../src/db/connection');
const { createRepositories } = require('../../src/repositories');
const { seedDemoData } = require('../../src/db/seedData');
const { fixedClock } = require('../../src/domain/clock');
const { isInServiceArea } = require('../../src/domain/geo');
const { startPingSweep } = require('../../src/server');

const V1 = '/api/v1';
const DESTINATION = { latitude: 36.8340, longitude: 10.3030 }; // Lac 3 Tech Hub
const PING = { latitude: 36.8352, longitude: 10.3038, accuracyMeters: 25 };

async function placeOrder(app, seed, { phone = DEMO_ACCOUNTS.omar.phone, destinationLocation } = {}) {
  const customer = await signInCustomer(request, app, phone);
  const r = seed.darLella;
  const body = {
    restaurantId: r.restaurantId,
    items: [{ menuItemId: r.items[0].menuItemId, quantity: 2 }],
    paymentMethod: 'CASH_ON_DELIVERY',
    ...(destinationLocation ? { destinationLocation } : {}),
  };
  const res = await request(app).post(`${V1}/customer/orders`).set('Authorization', customer).send(body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { customer, order: res.body.order };
}

async function startDelivery(app, seed, orderId) {
  const staff = await signIn(request, app, 'STAFF', DEMO_ACCOUNTS.darLellaStaff);
  const assigned = await request(app).post(`${V1}/restaurants/${seed.darLella.restaurantId}/orders/${orderId}/assign`)
    .set('Authorization', staff).send({ deliveryPersonId: seed.darLella.couriers.karimId });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
  const assignmentId = assigned.body.order.delivery.assignmentId;
  const courier = await signIn(request, app, 'DELIVERY', DEMO_ACCOUNTS.karim);
  const started = await request(app).post(`${V1}/delivery/assignments/${assignmentId}/start`).set('Authorization', courier);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  return { staff, courier, assignmentId };
}

test('ADR-0009 / US-38: checkout snapshot, courier ping, customer map + live ETA', async () => {
  const { app, seed, ctx } = createTestApp();
  const events = [];
  ctx.components.notifications.subscribe((e) => events.push(e));

  const { customer, order } = await placeOrder(app, seed, { destinationLocation: DESTINATION });
  assert.equal(ctx.repos.orders.findTrackingContext(order.orderId).destinationSource, 'CUSTOMER_DEVICE');

  const { staff, courier, assignmentId } = await startDelivery(app, seed, order.orderId);

  const before = await request(app).get(`${V1}/customer/orders/${order.orderId}/tracking`).set('Authorization', customer);
  assert.equal(before.status, 200);
  assert.equal(before.body.tracking.mapAvailable, true);
  assert.equal(before.body.tracking.courier, null);
  assert.equal(before.body.tracking.origin.lat, ctx.repos.restaurants.findById(seed.darLella.restaurantId).latitude);
  assert.equal(before.body.tracking.destination.lat, DESTINATION.latitude);
  assert.equal(before.body.tracking.tileStyle, 'https://tiles.openfreemap.org/styles/positron');
  assert.equal(before.body.tracking.attribution, '© OpenMapTiles · © OpenStreetMap contributors');
  assert.ok(before.body.tracking.etaMinutes >= 2);
  assert.equal(before.body.tracking.routeSource, 'roads');
  const { path: way, origin } = before.body.tracking;
  assert.ok(way.length > 2, 'follows roads, not one straight line');
  assert.deepEqual(way[0], [origin.lat, origin.lng]);
  assert.deepEqual(way.at(-1), [DESTINATION.latitude, DESTINATION.longitude]);

  const ping = await request(app).post(`${V1}/delivery/assignments/${assignmentId}/location`)
    .set('Authorization', courier).send(PING);
  assert.equal(ping.status, 200, JSON.stringify(ping.body));
  assert.equal(ping.body.location.recorded, true);
  assert.equal(ping.body.location.latitude, PING.latitude);
  assert.ok(ping.body.location.etaMinutes >= 2);

  // The 4-second throttle prevents a tight watchPosition loop from flooding the DB.
  const repeat = await request(app).post(`${V1}/delivery/assignments/${assignmentId}/location`)
    .set('Authorization', courier).send(PING);
  assert.equal(repeat.status, 200);
  assert.equal(repeat.body.location.recorded, false);
  assert.equal(ctx.repos.orders.findLatestPing(assignmentId).deliveryPersonId, seed.darLella.couriers.karimId);

  const live = await request(app).get(`${V1}/customer/orders/${order.orderId}/tracking`).set('Authorization', customer);
  assert.equal(live.status, 200);
  assert.equal(live.body.tracking.live, true);
  assert.equal(live.body.tracking.courier.lat, PING.latitude);
  assert.equal(live.body.tracking.courier.lng, PING.longitude);
  assert.equal(live.body.tracking.courier.at, ping.body.location.at);
  assert.equal(live.body.tracking.courier.history, undefined, 'no ping history is exposed');

  // Staff and the assigned courier see the same map (US-37).
  const staffView = await request(app).get(`${V1}/restaurants/${seed.darLella.restaurantId}/orders/${order.orderId}/tracking`)
    .set('Authorization', staff);
  assert.equal(staffView.status, 200);
  assert.equal(staffView.body.tracking.courier.lat, PING.latitude);
  const courierView = await request(app).get(`${V1}/delivery/assignments/${assignmentId}/tracking`).set('Authorization', courier);
  assert.equal(courierView.status, 200);
  assert.equal(courierView.body.tracking.orderId, order.orderId);

  const locationEvent = events.find((e) => e.type === 'DeliveryLocationUpdated');
  assert.ok(locationEvent);
  assert.equal(locationEvent.orderId, order.orderId);
  assert.equal(locationEvent.customerId, ctx.repos.orders.findTrackingContext(order.orderId).customerId);
  assert.equal(locationEvent.latitude, PING.latitude);

  // After the delivery is confirmed, no more pings are accepted.
  await request(app).post(`${V1}/delivery/assignments/${assignmentId}/confirm`).set('Authorization', courier).send({ cashCollected: true });
  const after = await request(app).post(`${V1}/delivery/assignments/${assignmentId}/location`)
    .set('Authorization', courier).send(PING);
  assert.equal(after.status, 409);
  assert.equal(after.body.error.code, 'DEL-001');
});

test('ADR-0009 / BR-15: tracking and pings never leak across customers, restaurants or couriers', async () => {
  const { app, seed } = createTestApp();
  const { customer: omar, order } = await placeOrder(app, seed); // Omar works at Lac 3 Tech Hub
  const { customer: yasmine } = await placeOrder(app, seed, { phone: DEMO_ACCOUNTS.yasmine.phone });
  const { staff, courier, assignmentId } = await startDelivery(app, seed, order.orderId);
  await request(app).post(`${V1}/delivery/assignments/${assignmentId}/location`)
    .set('Authorization', courier).send(PING).expect(200);

  // Another customer cannot read Omar's tracking, nor ping his courier.
  const otherCustomer = await request(app).get(`${V1}/customer/orders/${order.orderId}/tracking`).set('Authorization', yasmine);
  assert.equal(otherCustomer.status, 403);
  assert.equal(otherCustomer.body.error.code, 'AUTH-002');
  const customerPing = await request(app).post(`${V1}/delivery/assignments/${assignmentId}/location`)
    .set('Authorization', omar).send(PING);
  assert.equal(customerPing.status, 403);

  // Another courier of the same restaurant cannot read or ping this assignment.
  const amine = await signIn(request, app, 'DELIVERY', DEMO_ACCOUNTS.amine);
  assert.equal((await request(app).get(`${V1}/delivery/assignments/${assignmentId}/tracking`).set('Authorization', amine)).status, 404, 'own assignments only; no existence leak');
  assert.equal((await request(app).post(`${V1}/delivery/assignments/${assignmentId}/location`).set('Authorization', amine).send(PING)).status, 403);

  // Staff of the other restaurant and admin are refused too.
  const kramStaff = await signIn(request, app, 'STAFF', DEMO_ACCOUNTS.kramSnackStaff);
  assert.equal((await request(app).get(`${V1}/restaurants/${seed.darLella.restaurantId}/orders/${order.orderId}/tracking`).set('Authorization', kramStaff)).status, 403);
  const admin = await signIn(request, app, 'ADMIN', DEMO_ACCOUNTS.admin);
  assert.equal((await request(app).get(`${V1}/customer/orders/${order.orderId}/tracking`).set('Authorization', admin)).status, 403);
  assert.equal((await request(app).get(`${V1}/customer/orders/${order.orderId}/tracking`)).status, 401);
  assert.ok(staff.startsWith('Bearer '));
});

test('ADR-0009 / BR-15: SSE DeliveryLocationUpdated reaches only the viewer who owns the order', async () => {
  const { app, seed } = createTestApp();
  const server = app.listen(0);
  const { port } = server.address();
  try {
    const omar = await signInCustomer(request, app, DEMO_ACCOUNTS.omar.phone);
    const yasmine = await signInCustomer(request, app, DEMO_ACCOUNTS.yasmine.phone);
    const { order } = await placeOrder(app, seed);
    const { assignmentId } = await startDelivery(app, seed, order.orderId);
    const courier = await signIn(request, app, 'DELIVERY', DEMO_ACCOUNTS.karim);

    const openStream = async (token) => {
      const controller = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/events`, { headers: { Authorization: token }, signal: controller.signal });
      return { controller, reader: res.body.getReader() };
    };
    const mine = await openStream(omar);
    const theirs = await openStream(yasmine);
    const readUntil = async (reader, marker) => {
      let text = '';
      while (!text.includes(marker)) {
        const { value } = await reader.read();
        if (!value) break;
        text += Buffer.from(value).toString();
      }
      return text;
    };

    const pendingMine = readUntil(mine.reader, 'DeliveryLocationUpdated');
    await request(app).post(`${V1}/delivery/assignments/${assignmentId}/location`).set('Authorization', courier).send(PING).expect(200);
    const myText = await pendingMine;
    // Give Yasmine's stream time to receive anything that might leak.
    const theirText = await new Promise((resolve, reject) => {
      let text = '';
      const timer = setTimeout(() => resolve(text), 300);
      (async () => {
        try {
          while (true) {
            const { value, done } = await theirs.reader.read();
            if (done) break;
            text += Buffer.from(value).toString();
          }
          clearTimeout(timer);
          resolve(text);
        } catch (err) {
          clearTimeout(timer);
          reject(err);
        }
      })();
    });
    mine.controller.abort();
    theirs.controller.abort();

    assert.match(myText, /"latitude":36\.8352/);
    assert.match(myText, /"etaMinutes":\d+/);
    assert.equal(theirText.includes('DeliveryLocationUpdated'), false, 'Yasmine never receives Omar\'s location');
    assert.equal(theirText.includes('36.8352'), false);
  } finally {
    server.close();
  }
});

test('ADR-0009 / VAL-001: coordinates outside the service area are refused for pings and checkout', async () => {
  const { app, seed } = createTestApp();
  const customer = await signInCustomer(request, app, DEMO_ACCOUNTS.omar.phone);
  const badCheckout = await request(app).post(`${V1}/customer/orders`).set('Authorization', customer).send({
    restaurantId: seed.darLella.restaurantId,
    items: [{ menuItemId: seed.darLella.items[0].menuItemId, quantity: 1 }],
    paymentMethod: 'CASH_ON_DELIVERY',
    destinationLocation: { latitude: 34.0, longitude: 9.0 },
  });
  assert.equal(badCheckout.status, 400);
  assert.equal(badCheckout.body.error.code, 'VAL-001');

  const { order } = await placeOrder(app, seed, { phone: DEMO_ACCOUNTS.yasmine.phone });
  const { courier, assignmentId } = await startDelivery(app, seed, order.orderId);
  const farPing = await request(app).post(`${V1}/delivery/assignments/${assignmentId}/location`)
    .set('Authorization', courier).send({ latitude: 33.88, longitude: 10.3 });
  assert.equal(farPing.status, 400);
  assert.equal(farPing.body.error.code, 'VAL-001');
  const malformed = await request(app).post(`${V1}/delivery/assignments/${assignmentId}/location`)
    .set('Authorization', courier).send({ latitude: '36.8', longitude: 10.2 });
  assert.equal(malformed.status, 400);
});

test('ADR-0009 / NFR-12: self-hosted MapLibre assets and CSP allow tiles without external JS', async () => {
  const { app } = createTestApp();
  const res = await request(app).get('/customer');
  assert.equal(res.status, 200);
  const csp = res.headers['content-security-policy'];
  assert.match(csp, /connect-src[^;]*https:\/\/tiles\.openfreemap\.org/);
  assert.match(csp, /img-src[^;]*https:\/\/tiles\.openfreemap\.org/);
  assert.match(csp, /worker-src[^;]*'self'/);
  for (const page of ['/customer.html', '/delivery.html']) {
    assert.match((await request(app).get(page)).text, /href="\/vendor\/maplibre-gl\.css"/, `${page}: pins need this stylesheet`);
  }
  for (const asset of ['/js/map.js', '/vendor/maplibre-gl.mjs', '/vendor/maplibre-gl-worker.mjs', '/vendor/maplibre-gl.css']) {
    assert.equal((await request(app).get(asset)).status, 200, asset);
  }
  assert.equal((await request(app).get('/api/openapi.json')).status, 200);
});

test('ADR-0009 / NFR-03: positions are deleted after 2 hours, also when the delivery is finished', async () => {
  const { app, seed, ctx, clock, db } = createTestApp();
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM delivery_location_ping').get().n;
  const { order } = await placeOrder(app, seed);
  const { courier, assignmentId } = await startDelivery(app, seed, order.orderId);
  await request(app).post(`${V1}/delivery/assignments/${assignmentId}/location`).set('Authorization', courier).send(PING).expect(200);
  await request(app).post(`${V1}/delivery/assignments/${assignmentId}/confirm`).set('Authorization', courier).send({ cashCollected: true }).expect(200);

  clock.advanceMinutes(119);
  assert.equal(ctx.components.tracking.pruneOldPings(), 0);
  assert.equal(count(), 1, 'kept inside the 2-hour limit');
  clock.advanceMinutes(2);
  assert.equal(ctx.components.tracking.pruneOldPings(), 1);
  assert.equal(count(), 0, 'no position left, although no new ping arrived');
});

test('ADR-0009: the server sweeps old positions at start-up and on a timer, and survives a failure', async () => {
  let calls = 0;
  const errors = [];
  const tracking = { pruneOldPings: () => { calls += 1; if (calls === 1) throw new Error('db busy'); } };
  const stop = startPingSweep(tracking, { everyMs: 5, logger: { error: (m) => errors.push(m) } });
  assert.equal(calls, 1, 'runs at once');
  await new Promise((resolve) => setTimeout(resolve, 60));
  stop();
  assert.ok(calls >= 2, 'runs again on the timer');
  assert.equal(errors.length, 1);
});

test('ADR-0009: migration 007 moves places and orders saved in central Tunis to the real area', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'foodgo-')), 'old.db');
  let db = openDatabase(file);
  const repos = createRepositories(db);
  seedDemoData(repos, { clock: fixedClock('2026-12-22T08:00:00+01:00'), historyDays: 1 });
  db.exec(`DELETE FROM schema_migration WHERE name = '007_kram_coordinates.sql';
    UPDATE restaurant SET latitude = 36.8072, longitude = 10.1865;
    UPDATE organization SET latitude = 36.81, longitude = 10.205;
    INSERT INTO organization (organization_id, name, type, status, service_zone, latitude, longitude)
      VALUES ('org_x', 'Unknown Place', 'WORKPLACE', 'ACTIVE', 'LAC3_ZI_KRAM', 36.81, 10.205);
    UPDATE orders SET destination_lat = 36.81, destination_lng = 10.205, destination_source = 'WORKPLACE';`);
  db.close();

  db = openDatabase(file);
  assert.equal(db.prepare("SELECT longitude FROM restaurant WHERE name = 'Dar Lella'").get().longitude, 10.3045);
  assert.equal(db.prepare("SELECT longitude FROM organization WHERE name = 'Unknown Place'").get().longitude, null, 'no made-up pin');
  const orders = db.prepare('SELECT destination_lat AS lat, destination_lng AS lng FROM orders').all();
  assert.ok(orders.length > 0);
  assert.ok(orders.every((o) => isInServiceArea(o.lat, o.lng)));
  db.close();
  fs.rmSync(path.dirname(file), { recursive: true });
});
