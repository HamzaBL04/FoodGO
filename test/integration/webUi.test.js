'use strict';

const { createTestApp } = require('../helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

test('every role page and its script are served', async () => {
  const { app } = createTestApp();
  for (const page of ['/', '/staff', '/customer', '/restaurant', '/delivery', '/admin']) {
    const res = await request(app).get(page);
    assert.equal(res.status, 200, page);
    assert.match(res.headers['content-type'], /text\/html/);
    assert.match(res.text, /<script type="module" src="\/js\/\w+\.js"><\/script>/);
  }
  for (const asset of ['/js/api.js', '/js/customer.js', '/js/kitchen.js', '/js/signin.js', '/js/staff.js', '/css/app.css', '/css/signin.css',
    '/fonts/plus-jakarta-sans-latin-800-normal.woff2',
    '/img/signin-lunch.webp', '/img/signin-kitchen.webp']) {
    assert.equal((await request(app).get(asset)).status, 200, asset);
  }
});

test('security headers are set and the stack is not advertised', async () => {
  const { app } = createTestApp();
  const res = await request(app).get('/');
  assert.ok(res.headers['content-security-policy']);
  assert.equal(res.headers['x-powered-by'], undefined);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
});

test('meta endpoint exposes demo mode only', async () => {
  const { app } = createTestApp();
  const res = await request(app).get('/api/v1/meta');
  assert.deepEqual(Object.keys(res.body).sort(), ['demoMode', 'name', 'version']);
});

test('API documentation is served from docs/api/openapi.yaml', async () => {
  const { app } = createTestApp();
  const spec = await request(app).get('/api/openapi.json');
  assert.equal(spec.status, 200);
  assert.match(spec.body.openapi, /^3\./);
  assert.ok(Object.keys(spec.body.paths).length >= 30);
  const ui = await request(app).get('/api/docs/');
  assert.equal(ui.status, 200);
  assert.match(ui.text, /swagger-ui/);
});

test('FR-03: the main page is for customers only; staff, couriers and admins sign in on /staff', async () => {
  const { app } = createTestApp();
  const home = await request(app).get('/');
  assert.match(home.text, /id="otp-request"/);
  assert.match(home.text, /autocomplete="one-time-code"/);
  assert.doesNotMatch(home.text, /id="password-signin"/);
  assert.match(home.text, /href="\/staff"/);

  const staff = await request(app).get('/staff');
  assert.match(staff.text, /id="password-signin"/);
  assert.doesNotMatch(staff.text, /name="role"/, 'no role picker: the server takes the role from the account');
  assert.doesNotMatch(staff.text, /id="otp-request"/);
  assert.match(staff.text, /href="\/"/);
});

test('sign-in pages keep inputs labelled and demo accounts hidden until demo mode is confirmed', async () => {
  const { app } = createTestApp();
  for (const page of ['/', '/staff']) {
    const html = (await request(app).get(page)).text;
    for (const [, id] of html.matchAll(/<input[^>]*\bid="([^"]+)"/g)) {
      assert.match(html, new RegExp(`<label for="${id}"`), `${page}: #${id} has a visible label`);
    }
    assert.match(html, /class="demo" data-demo hidden/, `${page}: demo block starts hidden`);
  }
});

test('signed-in pages share the sign-in font, and every font the CSS loads is served', async () => {
  const { app } = createTestApp();
  for (const sheet of ['/css/app.css', '/css/signin.css']) {
    const css = (await request(app).get(sheet)).text;
    assert.match(css, /font-family: 'Plus Jakarta Sans'/, sheet);
    for (const [, font] of css.matchAll(/url\('(\/fonts\/[^']+)'\)/g)) {
      assert.equal((await request(app).get(font)).status, 200, `${sheet} loads ${font}`);
    }
  }
});


test('US-44: customer page loads with Today as the first Lunch Clock tab', async () => {
  const { app } = createTestApp();
  const html = (await request(app).get('/customer')).text;
  assert.match(html, /data-tab="today"[^>]*>Today<\/button>/);
  assert.match(html, /id="today-card"/);
  assert.match(html, /id="today-live"[^>]*aria-live="polite"/);
  // Today appears before Restaurants
  assert.ok(html.indexOf('data-tab="today"') < html.indexOf('data-tab="restaurants"'));
});
