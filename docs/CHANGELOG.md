# Changelog

All notable changes to FoodGO. Newest at the top. One line per change. Based on [Keep a Changelog](https://keepachangelog.com). Categories: **Added**, **Changed**, **Fixed**, **Removed**.

## [Unreleased]

### Added
- Lunch Clock customer screen (ADR-0011, US-44/US-45): Today tab shows server-driven lunch moment, one primary action, usual fill-cart flow (with replace confirmation and left-out items), refresh on live events/visibility/reconnect/deadline.
- Lunch Clock server/API (ADR-0011, US-44/US-45): `GET /api/v1/customer/today` returns server time/service date, lunch moment, today's own orders, restaurants, and usual-order suggestion (no auto-order). Pure `lunchMoment` domain rule + integration tests.
- Noon Run map (ADR-0011, US-42/US-43): courier run tracking endpoint + map shows restaurant, numbered stop pins, courier position, and route to current stop; customer sees "stop X of Y / on the way" before current stop and "You are the next stop" with live map/ETA when current.
- Noon Run staff/courier screens (ADR-0011, US-41/US-42): Kitchen Day Pack view can build a run (select workplaces, order stops with Up/Down, choose courier, confirm summary), list today's runs, and change courier before start. Delivery page shows current run (stops/bags/cash), starts run, confirms/fails bags, and keeps run location sharing active.
- Noon Run live location privacy for runs (ADR-0011 / US-43, extends ADR-0009): courier posts run location to `POST /delivery/runs/:runId/location`; position is recorded only for current-stop bags; later-stop customers get no courier/ETA/path in tracking or SSE; old single-assignment location route refuses run bags.
- Noon Run server/API (ADR-0011, US-41/US-42, server part): staff can create a delivery run grouping IN_PREPARATION orders into workplace stops, reassign the whole run before start, and list today's runs; courier can fetch current run and start the whole run at once. New migration 009 (`delivery_run`, run fields on `delivery_assignment`), `deliveryRuns` component, staff/delivery run routes, and integration tests. Single-order delivery still works; a bag in a run cannot be started via the single-delivery route.
- Kitchen Day can now start and pack orders (ADR-0010, agreed by the team on 22 Dec 2026; US-39, US-40). *Cook* has one button that starts every waiting order, only after the deadline, all or none (`POST /restaurants/{restaurantId}/orders/start-all`). Each order gets a bag number when it is started or assigned, per restaurant and day, never reused (migration 008). The new *Pack* view lists the bags by workplace and prints labels with first name and initial, workplace, dishes and cash to collect, without phone number or full name (`GET /restaurants/{restaurantId}/kitchen/bags`). The order board and the courier's page show the bag number; restaurant orders and assignments gain `bagNumber`.
- Live GPS delivery tracking and customer ETA (ADR-0009, proposed by Ali Chamakh and accepted by Hamza on 22 Dec 2026; US-36–US-38): MapLibre GL JS v6 self-hosted in `src/public/vendor/` with OpenFreeMap Positron tiles (no API key, sign-up or credit card), local routing by default with optional free FOSSGIS OSRM via `FOODGO_OSRM_URL`, migrations 005–006, `src/domain/geo.js`, `src/adapters/routingAdapter.js`, `src/components/deliveryTracking.js`, `src/public/js/map.js`, customer/staff/courier tracking endpoints and BR-15-filtered `DeliveryLocationUpdated` SSE events, CSP tightened to the tile host, 9 new tests.
- **Kitchen Day** tab for restaurant staff (US-35), read only: *Plan* shows today's orders per dish beside today's forecast, *Cook* shows one large number per dish. The server clock suggests Plan before the deadline and Cook after it; staff can open either. New route `GET /restaurants/{restaurantId}/kitchen`. Cancelled and rejected orders are not counted, a renamed dish counts once, and the page updates when an order arrives or is cancelled. No order status changes and no AI-written text on this page.
- Orders can end without delivery (ADR-0008, rules decided by Hamza on 21 Dec 2026, teammates to confirm): a customer cancels before the deadline (`POST /customer/orders/{orderId}/cancel`, US-29); staff reject before assignment with a reason the customer sees (`POST /restaurants/{restaurantId}/orders/{orderId}/reject`, US-34); the assigned courier records a failed delivery with a reason (`POST /delivery/assignments/{assignmentId}/fail`, US-20). New order states CANCELLED, REJECTED, DELIVERY_FAILED; payment statuses REFUNDED and VOID (sandbox refund); migration 004 stores the reason. The admin monitor lists today's failed deliveries; the restaurant board has a Closed column. Order views gain `cancellable` and `closure`. State diagram in `docs/uml/state-order.mmd`.
- Public demo deployment on Render's free plan (US-31): `render.yaml` Blueprint, `docs/deployment.md` with the free plan's limits (sleeps when idle, demo data resets on restart), and a `TRUST_PROXY` setting so the sign-in rate limit counts each visitor behind the host's proxy.
- AI-First Activity 1 (SRS with prompt engineering): 11 prompts run in fresh Claude sessions, raw outputs and comparisons (`docs/activity1-prompt-engineering/`).
- Branch protection on `main` (ruleset "protect main": PR + 1 approval + 3 checks, no bypass), with evidence in the Setup Report; merge checklist in `CONTRIBUTING.md`.
- Lab 6 workspace from the CS 488 starter template: `AI_CONTEXT.md` with per-tool AI configs (Claude, Copilot, Cursor), `CONTRIBUTING.md`, PR and issue templates, git hooks with a docs reminder, setup and structure scripts, `.env.example`, `docs/architecture.md`, `docs/setup.md`, ADRs 0001–0006, this changelog, Setup Report (ADR-0003).
- `npm start`, `npm run dev` and `npm run seed` read an optional `.env` file.
- CI job "Docs reminder" (never fails).
- Service area: FoodGO serves only Lac 3 / Zone Industrielle Le Kram (one area), to cut lunchtime traffic there (FR-32, BR-17, ADR-0007). Restaurants and workplaces carry a zone (migration 003); restaurants outside the area cannot join; orders outside the area are refused with ORDER-003; the area is shown to every role.

- Lab 2 complete SRS in the Lab 2 template (`docs/lab2-srs/`), generated from the reviewed requirements, the Lab 3 worksheet and the test traceability; NFR-14 (compatibility) and NFR-15 (legal/compliance, unresolved) added by the Lab 2 validation checklist.
- Lab 3 requirements-engineering practical session: worksheet (markdown + PDF) and SRS skeleton with revised Sections 4–5; joining rule numbered BR-18 (`docs/lab3-practical/`).
- `scripts/md-to-pdf.js` embeds local images and can join several files into one PDF.
- Lab 5 design practical session: filled-in handout (.docx), markdown worksheet, SDD Sections 1–2 skeleton, UC-15 forecast sequence diagram (`docs/lab5-design/`).

### Fixed
- The delivery map draws the way along real roads instead of one straight line (`src/domain/roadGraph.js`, OpenStreetMap extract in `src/adapters/data/`); a dashed line marks a guess. The tracking API gains `path`.
- Demo places and the allowed GPS box are in the real Lac 3 / Zone Industrielle Le Kram; they had been set in central Tunis, so real positions in the area were refused (migration 007).
- The map's stylesheet is loaded, so the restaurant, destination and courier pins show.
- Courier positions are now deleted once they are 2 hours old, as ADR-0009 says, even when the delivery is finished and sends no new position (checked at start-up and every 10 minutes).
- The customer's live map no longer goes blank when another of their orders is updated.

### Changed
- Order Management now exposes intention-revealing delivery transitions (`markAssigned`, `dispatch`, `markDelivered`, `markDeliveryFailed`) that load the assignment themselves (US-33, BR-10/BR-11); `applyTransition`/`applyClosingTransition` are private to `orderManagement.js`. No behaviour change.
- The restaurant page reloads once for a burst of live events instead of once per event, and no longer reloads each time a courier's position changes.
- The prep forecast leaves cancelled and rejected orders out of its input, since they were never cooked (failed deliveries still count).
- Signed-in pages (customer, restaurant, delivery, admin) restyled to match the new sign-in look, without photos: Plus Jakarta Sans everywhere, white sticky top bar, pill-shaped tabs, rounded cards with soft shadows, one orange action colour, a floating cart bar, and short entrance motion that is off under reduced motion. Status chips keep their text labels. Bricolage Grotesque and IBM Plex Sans font files removed (no longer used). No API or behaviour change.
- Fixed: on the restaurant menu and other table cards, the Remove buttons no longer spill out of the card; table controls are compact and a table too wide for a phone scrolls inside its card.
- Sign-in redesign: the main page (`/`) is now for customers only (phone number, then a 6-box code that accepts paste and SMS autofill); staff, delivery people and administrators sign in on a new **Partner sign in** page (`/staff`), linked from the main page. Full-bleed photo with a bottom sheet on phones, photo panel on desktop, Plus Jakarta Sans and an orange action colour that passes 4.5:1. Errors now appear under the field instead of a toast. Signing out or an expired session sends staff back to `/staff`. No API change.
- One sign-in form for staff, delivery people and administrators: the role picker is gone and the server takes the role from the account that owns the identity (`POST /auth/signin` no longer takes `role`; a role sent by the client is ignored). An identity found under two roles fails closed.
- Licence: MIT (from the starter template).
- Creating a restaurant (admin) or a workplace (staff) now requires `serviceZone` (`LAC3_ZI_KRAM`, the only value).
- Demo data moved into the service area: Dar Lella stays; "Campus Bites" renamed Kram Snack (staff sign-in `staff@kramsnack.tn`); fictional workplaces Lac 3 Business Tower, Lac 3 Tech Hub, Kram Textile Works. Run `npm run seed` to rebuild a local database.
- UML revised after the Lab 5 peer review: Admin component and missing dependencies, control classes and forecast classes in the class diagram, sequence notation fixes; backlog story US-33 for intention-revealing order transitions.
- Proposal (v1.1), backlog (US-32), README, guides, architecture, OpenAPI and the demo video describe the new positioning.

### Fixed
- Only the Payment component writes a payment status (D-03): the checkout row and the order's projection are written in one call; Order Management no longer writes it, and e-payment orders no longer write the row twice (found by the Lab 5 peer review).

## [0.1.0] — 2026-11-01 — Midterm MVP

### Added
- Data layer: SQLite schema for the 12 SDD entities, scoped repositories, transactions, deterministic demo seed with 4 weeks of history (#1).
- Authentication: password sign-in for staff, delivery and admin; SMS one-time code for customers; sessions; admin restaurant and staff provisioning (#2).
- Restaurant management: menu and availability, deadline and payment settings, in-person customer registration, eligibility, delivery team accounts (#3).
- Ordering: pre-order submission with deadline gate, availability check, payment Strategy, idempotent retries, live events (#4).
- Delivery: assignment, start, confirmation with cash recording, end-to-end scenario test (#5).
- Web interfaces for customers, restaurants, delivery people and administrators (#6).
- AI-assisted Prep forecast for restaurants, FR-31 (#7).
- Documentation: proposal, backlog and NFRs, UML, OpenAPI with Swagger UI, traceability matrix, guides, AI usage log, ethics reflection (#8).
- Captioned demo video and its recording script (#10).

### Changed
- Order board and order history load items and assignments in batches; 8 new indexes; order board p50 52.7 → 9.8 ms (#9).
- Coverage measured over all server code (97.3 %); unit tests for components (#12).

### Fixed
- `npm install` no longer needs a C++ compiler (prebuilt SQLite binaries) (#11).
- Demo mode (SMS code on screen) is off by default in production (#12).
- Project documents corrected to describe the real Sprint 1 process (#12).
