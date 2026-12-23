# Noon Run and Lunch Clock: Ali's plan for GitHub Copilot

For Ali Chamakh. Written on 22 December 2026 against `main` at `be20bfb` plus pull request 28. Nothing in this plan is built yet.

**Noon Run** lets staff group today's bags into one trip for one courier, stop by stop. **Lunch Clock** gives customers a home page that shows the right thing for the time of day: order, wait, on the way, enjoy.

The work is 8 prompts. Each prompt makes one pull request.

## Before you start

1. **Merge [pull request 28](https://github.com/HamzaBL04/foodGO/pull/28) first.** It adds bag numbers and the Pack view, and this plan uses both. It needs one teammate's approval, and Ali can give it.
2. **Agree on the ten questions below** with Hamza and Mohamed. They are rules for the business, so Copilot must not choose them.
3. Fill in the "Team decisions" block. It goes into Prompt 1.

## Questions the team must settle

The suggestions are only suggestions. Change any of them. Numbers 3 to 10 are the ones already open; 11 and 12 came up while writing this plan.

| # | Question | Suggestion | Why |
|---|---|---|---|
| 3 | Is a stop a workplace or a building? | A workplace | The app knows workplaces. It does not know buildings. |
| 4 | Which orders can join a run? | Only orders being prepared | They have a bag number and the customer can no longer cancel. |
| 5 | What if one order in the run cannot be assigned? | Nothing is assigned, and staff see which order is the problem | Nobody has to guess what is half done. |
| 6 | Can staff change the courier afterwards? | Yes, for the whole run, until it leaves | Couriers get sick or delayed. This is impossible today. |
| 7 | Does the courier confirm each bag or the whole stop? | Each bag | Cash and failed deliveries belong to one bag. |
| 8 | Who decides the order of the stops? | Staff, by hand | The map could suggest an order later. |
| 9 | What does a customer see during a run? | Always "You are stop 2 of 3". Live position and time only when they are the next stop | The live map already exists, but its time assumes a direct trip. For stop 2 it would be wrong, and it would show the courier at other customers. |
| 10 | What is "your usual"? | The last delivered order | Easy to explain, and it needs no guessing. |
| 11 | Can a courier have two unfinished runs? | No, one at a time | The courier page then always knows which run to show. |
| 12 | Can customers see their own bag number? | Yes, once it is packed | They can find their bag. Today only staff and couriers see it. |

### Team decisions block

Edit the answers if the team chose something else, and fill in the last line. Leave it empty until everyone has really answered.

```text
TEAM DECISIONS
3. A stop is a workplace.
4. Only orders being prepared (IN_PREPARATION) can join a run.
5. If one order cannot be assigned, nothing is assigned and staff see which order.
6. Staff can change the courier of the whole run until it leaves.
7. The courier confirms or fails each bag separately.
8. Staff set the order of the stops by hand.
9. During a run a customer always sees "stop X of Y". They see the live position and time only when their stop is the next one.
10. "Your usual" is the customer's last delivered order.
11. A courier has at most one unfinished run at a time.
12. Customers see their own bag number once the order is packed.
Agreed by (names and date): Ali Chamakh (proceeded by user instruction; Hamza & Mohamed sign-off pending) ? 2026-12-23
```

## How to work with each prompt

1. Update your computer: `git checkout main`, `git pull`, `npm install`. Then create the branch named above the prompt.
2. Open the repository in VS Code and open Copilot Chat. Start a **new chat** for each prompt.
3. Choose **Plan** in the menu at the bottom of the chat and paste the whole prompt. Read the plan and correct it. Then choose **Start Implementation**, which switches to **Agent**. ([GitHub's guide](https://docs.github.com/en/copilot/how-tos/chat-with-copilot/chat-in-ide))
4. Read every changed line. If you cannot explain a line, ask Copilot to explain it or to write it more simply. This is what you will be asked at the defense.
5. Do the checks under the prompt. Run `npm run lint` and `npm run coverage` yourself. On Windows, run `./scripts/update-structure.sh` in Git Bash.
6. Fill in "Human decisions" in the AI usage log with what you really decided or changed.
7. Commit with an AI trailer, as `CONTRIBUTING.md` asks. For example, `Co-Authored-By: GitHub Copilot <copilot@github.com>`.
8. Open the pull request with the template. Hamza or Mohamed approves it, because you cannot approve your own. Merge it before you start the next prompt.

If Copilot goes in circles, stop it, undo the changes, start a new chat and paste the prompt again. Do not let it change tests until they pass.

## The order

| Prompt | Result | Needs |
|---|---|---|
| 1 | The team's rules, written down | Pull request 28 and the answers |
| 2 | Safer order changes, nothing visible | 1 |
| 3 | Noon Run on the server | 2 |
| 4 | Live location for a run | 3 |
| 5 | Noon Run screens for staff and courier | 4 |
| 6 | Map with all stops, and the customer's stop | 5 |
| 7 | Lunch Clock on the server | 1 |
| 8 | Lunch Clock screen | 7 |

Lunch Clock does not depend on Noon Run. If time is short, do 1, 7 and 8 first: that is the smaller feature, and customers see it straight away. Noon Run is only useful once Prompt 5 is merged, so do not stop between 3 and 5.

If someone else merges a migration, an ADR or a story first, the numbers 009, ADR-0011 and US-41 to US-45 may be taken. Use the next free ones.

## The prompts

### Prompt 1: Write down the team's rules

Branch: `docs/adr-0011-noon-run-lunch-clock`

```text
TASK 1: WRITE DOWN THE TEAM'S RULES (documentation only)

ABOUT THE PROJECT
FoodGO is a lunch pre-order web app for one area of Tunis (Lac 3 / Zone Industrielle Le Kram). Employees order before a morning deadline and the restaurant's own staff deliver at noon. Roles: customer, restaurant staff, delivery person (courier), administrator. Stack: Node.js 22.14+, Express 5, better-sqlite3, plain HTML/CSS/ES modules with no build step, node:test + supertest. API base: /api/v1.

RULES FOR THIS WHOLE TASK
- Read AI_CONTEXT.md first, then every file listed under READ. Follow the existing style.
- Layers: a route validates, calls one component and responds. Only src/repositories/ contains SQL. Only src/components/orderManagement.js changes an order's status, through src/domain/orderState.js.
- Repository methods on restaurant data take restaurantId as a required argument.
- Writes that belong together go in one repos.unitOfWork(). Publish events only after it commits (D-08).
- Errors: AppError with an existing code only (VAL-001 = 400, AUTH-002 = 403, NOT-FOUND = 404, DEL-001 and ORDER-001 = 409).
- Time comes from the injected clock on the server, never from the browser. Money is integer millimes inside the server.
- Frontend: put all server data through esc(). No inline event handlers (the CSP blocks them). No new dependency.
- Do not invent a business rule. If something is not in this prompt, AI_CONTEXT.md or docs/decisions/, stop and ask me.
- Do not touch unrelated code. Never skip, delete or weaken a test to make it pass.
- Do not commit, push or open a pull request. I do that after reading your changes.

BEFORE YOU EDIT: show me a short plan (files, new functions, tests) and wait for my OK.

READ
docs/decisions/TEMPLATE.md, docs/decisions/0009-gps-delivery-tracking.md, docs/decisions/0010-kitchen-day-start-all-and-bag-labels.md, docs/README.md, docs/requirements/BACKLOG.md, docs/ai/AI_USAGE_LOG.md.

THE TEAM'S DECISIONS
[ALI: PASTE THE FILLED-IN "TEAM DECISIONS" BLOCK HERE]

If that block is missing, or its "Agreed by" line is empty, stop and tell me. Do not fill it in yourself.

DO
1. Create docs/decisions/0011-noon-run-and-lunch-clock.md from the template. Record each decision with its reason, who agreed and when, exactly as written in the block. Do not claim anyone agreed who is not on the "Agreed by" line.
2. In the same ADR, record these technical choices as proposed by this plan:
   - A run groups existing delivery assignments. It does not replace them, and single-order delivery keeps working as today.
   - A stop is all the bags of one run that go to one workplace.
   - Progress ("2 of 3 stops done") is calculated from the assignments, never stored.
   - A bag inside a run leaves with the run, so the single "start delivery" route refuses it.
3. Add five planned stories to docs/requirements/BACKLOG.md in the existing table format:
   US-41 staff create a noon run; US-42 courier starts and follows a run; US-43 customer sees their stop; US-44 customer home shows the right moment of the day; US-45 customer refills the cart with their usual.
   Mark them planned, not done.
4. Add GitHub Copilot to the Tools table of docs/ai/AI_USAGE_LOG.md.
5. If other docs keep a list of ADRs, add ADR-0011 to it.

NOT IN THIS TASK: any change in src/ or test/.

FINISH
- Test titles name the story and requirement IDs. Use createTestApp() from test/helpers.js. If a test moves the clock far ahead, sign in again: sessions expire.
- Update docs/CHANGELOG.md only if ADRs are normally listed there.
- Add one row to the Log table in docs/ai/AI_USAGE_LOG.md: tool GitHub Copilot, prompt 1 of docs/ai/copilot-plan-noon-run-lunch-clock.md, what you produced. Leave "Human decisions" as "TODO: Ali" for me to fill in truthfully.
- Run npm run lint, npm run coverage, npm run traceability and ./scripts/update-structure.sh. Show me the real results. If something fails, say so.
- Then explain the change in simple words: what each new function does, why it is in that file, and what would go wrong without the main check.
```

**Check it yourself before the pull request**

- Read ADR-0011 against the answers your team really gave.
- Copy this plan file into the repository as `docs/ai/copilot-plan-noon-run-lunch-clock.md` in the same pull request, so the AI usage log can point to the exact prompts.

**Be ready to answer**

- What is an ADR, and why write one before the code?
- Which of these rules came from the team, and which were only technical choices?

### Prompt 2: Make order changes safer first

Branch: `refactor/us-33-order-transitions`

```text
TASK 2: MAKE ORDER CHANGES SAFER FIRST (US-33, no visible change)

ABOUT THE PROJECT
FoodGO is a lunch pre-order web app for one area of Tunis (Lac 3 / Zone Industrielle Le Kram). Employees order before a morning deadline and the restaurant's own staff deliver at noon. Roles: customer, restaurant staff, delivery person (courier), administrator. Stack: Node.js 22.14+, Express 5, better-sqlite3, plain HTML/CSS/ES modules with no build step, node:test + supertest. API base: /api/v1.

RULES FOR THIS WHOLE TASK
- Read AI_CONTEXT.md first, then every file listed under READ. Follow the existing style.
- Layers: a route validates, calls one component and responds. Only src/repositories/ contains SQL. Only src/components/orderManagement.js changes an order's status, through src/domain/orderState.js.
- Repository methods on restaurant data take restaurantId as a required argument.
- Writes that belong together go in one repos.unitOfWork(). Publish events only after it commits (D-08).
- Errors: AppError with an existing code only (VAL-001 = 400, AUTH-002 = 403, NOT-FOUND = 404, DEL-001 and ORDER-001 = 409).
- Time comes from the injected clock on the server, never from the browser. Money is integer millimes inside the server.
- Frontend: put all server data through esc(). No inline event handlers (the CSP blocks them). No new dependency.
- Do not invent a business rule. If something is not in this prompt, AI_CONTEXT.md or docs/decisions/, stop and ask me.
- Do not touch unrelated code. Never skip, delete or weaken a test to make it pass.
- Do not commit, push or open a pull request. I do that after reading your changes.

BEFORE YOU EDIT: show me a short plan (files, new functions, tests) and wait for my OK.

WHY
Today deliveryManagement.js calls orders.applyTransition(order, status, { assignment }) and builds that context itself. The State guards (BR-10, BR-11) therefore trust whatever the caller passes. The next task moves many orders at once, so this must be fixed first.

READ
src/components/orderManagement.js, src/components/deliveryManagement.js, src/domain/orderState.js, story US-33 in docs/requirements/BACKLOG.md, test/unit/components.test.js, test/integration/delivery.test.js, test/integration/orderEndStates.test.js.

DO
1. In orderManagement.js add four functions with clear names: markAssigned, dispatch, markDelivered, markDeliveryFailed. Each one loads the order's assignment itself with repos.orders.findAssignmentForOrder, then goes through the State pattern. markDelivered and markDeliveryFailed also take the acting principal; markDeliveryFailed takes the reason and note.
2. Keep them safe to call inside the caller's unitOfWork(). They do not publish events.
3. Change deliveryManagement.js to use them.
4. Stop exporting applyTransition and applyClosingTransition. They become private to orderManagement.js.
5. Keep the bag number rule inside applyTransition (ADR-0010).

TESTS
- All existing tests pass. Change a test only where it used the two functions that are now private.
- New: dispatch refuses an order whose assignment is not STARTED; markDelivered refuses a courier who is not the assignee.

NOT IN THIS TASK: new routes, new screens, new behaviour.

FINISH
- Test titles name the story and requirement IDs. Use createTestApp() from test/helpers.js. If a test moves the clock far ahead, sign in again: sessions expire.
- Update docs/CHANGELOG.md, US-33 in docs/requirements/BACKLOG.md, and docs/architecture.md or docs/uml/ where they name applyTransition.
- Add one row to the Log table in docs/ai/AI_USAGE_LOG.md: tool GitHub Copilot, prompt 2 of docs/ai/copilot-plan-noon-run-lunch-clock.md, what you produced. Leave "Human decisions" as "TODO: Ali" for me to fill in truthfully.
- Run npm run lint, npm run coverage, npm run traceability and ./scripts/update-structure.sh. Show me the real results. If something fails, say so.
- Then explain the change in simple words: what each new function does, why it is in that file, and what would go wrong without the main check.
```

**Check it yourself before the pull request**

- Run `npm start` and deliver one order from start to finish.
- Search the code: `applyTransition` should appear only in `orderManagement.js` (docs can mention it as history).

**Be ready to answer**

- What is the State pattern doing here?
- What could go wrong when the caller supplies the assignment itself?
- What is a refactor, and how do you know behaviour did not change?

### Prompt 3: Noon Run on the server

Branch: `feat/noon-run-api`

```text
TASK 3: NOON RUN ON THE SERVER (US-41, US-42)

ABOUT THE PROJECT
FoodGO is a lunch pre-order web app for one area of Tunis (Lac 3 / Zone Industrielle Le Kram). Employees order before a morning deadline and the restaurant's own staff deliver at noon. Roles: customer, restaurant staff, delivery person (courier), administrator. Stack: Node.js 22.14+, Express 5, better-sqlite3, plain HTML/CSS/ES modules with no build step, node:test + supertest. API base: /api/v1.

RULES FOR THIS WHOLE TASK
- Read AI_CONTEXT.md first, then every file listed under READ. Follow the existing style.
- Layers: a route validates, calls one component and responds. Only src/repositories/ contains SQL. Only src/components/orderManagement.js changes an order's status, through src/domain/orderState.js.
- Repository methods on restaurant data take restaurantId as a required argument.
- Writes that belong together go in one repos.unitOfWork(). Publish events only after it commits (D-08).
- Errors: AppError with an existing code only (VAL-001 = 400, AUTH-002 = 403, NOT-FOUND = 404, DEL-001 and ORDER-001 = 409).
- Time comes from the injected clock on the server, never from the browser. Money is integer millimes inside the server.
- Frontend: put all server data through esc(). No inline event handlers (the CSP blocks them). No new dependency.
- Do not invent a business rule. If something is not in this prompt, AI_CONTEXT.md or docs/decisions/, stop and ask me.
- Do not touch unrelated code. Never skip, delete or weaken a test to make it pass.
- Do not commit, push or open a pull request. I do that after reading your changes.

BEFORE YOU EDIT: show me a short plan (files, new functions, tests) and wait for my OK.

GOAL
Staff group today's bags into one trip for one courier. The courier starts the trip once, and every bag leaves together.

READ
docs/decisions/0011-noon-run-and-lunch-clock.md (the agreed rules; if it differs from this prompt, the ADR wins and you tell me), src/components/deliveryManagement.js, src/components/orderManagement.js, src/components/kitchenComponent.js, src/components/presenters.js (amountToCollect, labelName), src/components/notificationComponent.js, src/repositories/orderRepository.js, src/db/migrations/008_bag_number.sql, src/api/routes/staffRoutes.js, src/api/routes/deliveryRoutes.js, src/api/schemas.js, src/context.js, test/integration/kitchenPacking.test.js.

CHECK FIRST: if docs/decisions/0011-noon-run-and-lunch-clock.md does not exist, or orderManagement.js has no markAssigned, stop and tell me.

DATABASE: new migration src/db/migrations/009_delivery_run.sql
- Table delivery_run: run_id, restaurant_id, delivery_person_id, service_date, created_at, started_at (null until the courier leaves).
- delivery_assignment gets two nullable columns: run_id and stop_number. Null means a single delivery, as today.
- Add the index the "current run" query needs. Follow how migration 008 is written.

COMPONENT: new file src/components/deliveryRuns.js, connected in src/context.js
1. createRun(principal, restaurantId, { deliveryPersonId, orderIds })
   - The courier is active and works for this restaurant. Every order belongs to this restaurant, is for today, is IN_PREPARATION and has no assignment.
   - A stop is a workplace. Stop 1 is the workplace of the first order in orderIds, stop 2 the next new workplace, and so on.
   - A courier can have only one unfinished run at a time, if ADR-0011 says so.
   - All or none, in one unitOfWork(). If one order fails, nothing is written, no event is published, and the error message names that order.
2. changeCourier(principal, restaurantId, runId, deliveryPersonId): only before the run starts. It moves the run and all its assignments together. Both couriers' screens must refresh; the order status does not change.
3. listRuns(restaurantId): today's runs with courier name, stops and progress.
4. getCurrentRun(principal): this courier's unfinished run, or null. For each stop: number, workplace name and zone, workplace latitude and longitude (null if unknown), done or not, and its bags (assignmentId, orderId, bagNumber, customer label name, items, status, cash to collect). Add the total cash still to collect.
5. startRun(principal, runId): only the run's own courier. Sets started_at, marks every assignment STARTED and dispatches every order in one unitOfWork(). A second start is refused with DEL-001.
Rules that are calculated, not stored: a stop is done when all its bags are COMPLETED or FAILED; the current stop is the lowest stop that is not done; the run is finished when all stops are done.

Reuse the checks and writes of assignOrder and startDelivery by extracting shared helpers in deliveryManagement.js. Do not copy them, and do not publish events from inside the shared transaction. startDelivery must refuse a bag that belongs to a run ("Start the run instead"). confirmDelivery and failDelivery keep working for each bag exactly as today.

ROUTES
- POST /restaurants/:restaurantId/delivery-runs
- GET /restaurants/:restaurantId/delivery-runs
- POST /restaurants/:restaurantId/delivery-runs/:runId/courier
- GET /delivery/runs/current
- POST /delivery/runs/:runId/start
Validate bodies in schemas.js: orderIds has at least one entry, no duplicates, and a technical limit of 200.

TESTS: new file test/integration/noonRun.test.js
- Happy path: create, start, confirm each bag, run finished.
- One bad order: nothing assigned, nobody notified, message names the order.
- Another restaurant's order or courier is refused. Another courier can neither see nor start the run.
- An order still SUBMITTED is refused. Starting twice is refused.
- One failed bag does not stop the others, and the stop still becomes done.
- Total cash is the sum of unpaid cash bags only.
- Changing the courier works before the start and is refused after it.
- Single-order assignment still works.

NOT IN THIS TASK: screens, the live location, a suggested stop order, adding or removing orders after a run is created, deleting a run.

FINISH
- Test titles name the story and requirement IDs. Use createTestApp() from test/helpers.js. If a test moves the clock far ahead, sign in again: sessions expire.
- Update docs/CHANGELOG.md, docs/api/openapi.yaml, docs/architecture.md, AI_CONTEXT.md if it lists components or tables, US-41 and US-42 in the backlog (server part only).
- Add one row to the Log table in docs/ai/AI_USAGE_LOG.md: tool GitHub Copilot, prompt 3 of docs/ai/copilot-plan-noon-run-lunch-clock.md, what you produced. Leave "Human decisions" as "TODO: Ali" for me to fill in truthfully.
- Run npm run lint, npm run coverage, npm run traceability and ./scripts/update-structure.sh. Show me the real results. If something fails, say so.
- Then explain the change in simple words: what each new function does, why it is in that file, and what would go wrong without the main check.
```

**Check it yourself before the pull request**

- Read `createRun` line by line. Find the transaction and the place where events are published after it.
- Try the routes in `/api/docs`, including one order that is not ready.

**Be ready to answer**

- What does "all or none" mean, and what is a transaction?
- Why are events published after the transaction and not inside it?
- Why is progress calculated instead of saved in the database?
- How do you stop one restaurant from touching another restaurant's run?

### Prompt 4: Live location for a run

Branch: `feat/noon-run-location`

```text
TASK 4: LIVE LOCATION FOR A RUN (US-43, extends ADR-0009)

ABOUT THE PROJECT
FoodGO is a lunch pre-order web app for one area of Tunis (Lac 3 / Zone Industrielle Le Kram). Employees order before a morning deadline and the restaurant's own staff deliver at noon. Roles: customer, restaurant staff, delivery person (courier), administrator. Stack: Node.js 22.14+, Express 5, better-sqlite3, plain HTML/CSS/ES modules with no build step, node:test + supertest. API base: /api/v1.

RULES FOR THIS WHOLE TASK
- Read AI_CONTEXT.md first, then every file listed under READ. Follow the existing style.
- Layers: a route validates, calls one component and responds. Only src/repositories/ contains SQL. Only src/components/orderManagement.js changes an order's status, through src/domain/orderState.js.
- Repository methods on restaurant data take restaurantId as a required argument.
- Writes that belong together go in one repos.unitOfWork(). Publish events only after it commits (D-08).
- Errors: AppError with an existing code only (VAL-001 = 400, AUTH-002 = 403, NOT-FOUND = 404, DEL-001 and ORDER-001 = 409).
- Time comes from the injected clock on the server, never from the browser. Money is integer millimes inside the server.
- Frontend: put all server data through esc(). No inline event handlers (the CSP blocks them). No new dependency.
- Do not invent a business rule. If something is not in this prompt, AI_CONTEXT.md or docs/decisions/, stop and ask me.
- Do not touch unrelated code. Never skip, delete or weaken a test to make it pass.
- Do not commit, push or open a pull request. I do that after reading your changes.

BEFORE YOU EDIT: show me a short plan (files, new functions, tests) and wait for my OK.

WHY
Live tracking (ADR-0009) works for one assignment at a time. In a run, one phone carries bags for many customers. Today's time estimate also assumes the courier drives straight to one customer, which is wrong for stop 2 or 3.

READ
docs/decisions/0009-gps-delivery-tracking.md, docs/decisions/0011-noon-run-and-lunch-clock.md (if it differs from this prompt, the ADR wins and you tell me), src/components/deliveryTracking.js, src/components/deliveryRuns.js, src/components/orderManagement.js (orderView, orderViews), src/api/routes/deliveryRoutes.js, src/api/routes/orderRoutes.js, src/repositories/orderRepository.js, src/public/js/map.js (etaBadge), test/integration/gpsDeliveryTracking.test.js.

CHECK FIRST: if src/components/deliveryRuns.js does not exist, stop and tell me.

DO
1. Add POST /delivery/runs/:runId/location with the same body schema and rate limiter as the assignment route. Only the run's own courier, only after it started.
2. The position is recorded only for bags still on the way at the CURRENT stop. Customers of later stops receive no position. Keep the existing limits: one position every 4 seconds per bag, deleted after 2 hours, inside the service area only.
3. The old single-assignment location route refuses a bag that belongs to a run (DEL-001), so it cannot be used to go around rule 2.
4. getTracking returns a new field stop: null for a single delivery, or { number, total, isCurrent } for a run.
5. When the viewer is a CUSTOMER and their stop is not the current one, courier, etaMinutes, distanceKm and path are null and live is false. We do not guess a time.
6. A customer's own orders (orderView) also return stop: { number, total } or null. For lists, load it in one query, not one query per order.
7. When the last bag of a stop is finished, publish DeliveryStatusChanged after the commit for the orders of the next stop, so those customers' screens refresh. Do not send them an OrderStatusChanged event: their order status did not change.

TESTS
- At stop 1, a stop 1 customer gets the position; a stop 2 customer gets neither position nor time, both from the tracking route and from the event stream filter (visibleTo).
- After stop 1 is done, the stop 2 customer gets the position.
- Another courier cannot post a location for this run.
- The old route refuses a bag of a run and still works for a single delivery.
- Existing GPS tests pass unchanged.

NOT IN THIS TASK: screens, a predicted arrival time for later stops.

FINISH
- Test titles name the story and requirement IDs. Use createTestApp() from test/helpers.js. If a test moves the clock far ahead, sign in again: sessions expire.
- Update docs/CHANGELOG.md, docs/api/openapi.yaml, docs/architecture.md, and a short note in ADR-0009 that points to ADR-0011 for runs.
- Add one row to the Log table in docs/ai/AI_USAGE_LOG.md: tool GitHub Copilot, prompt 4 of docs/ai/copilot-plan-noon-run-lunch-clock.md, what you produced. Leave "Human decisions" as "TODO: Ali" for me to fill in truthfully.
- Run npm run lint, npm run coverage, npm run traceability and ./scripts/update-structure.sh. Show me the real results. If something fails, say so.
- Then explain the change in simple words: what each new function does, why it is in that file, and what would go wrong without the main check.
```

**Check it yourself before the pull request**

- Check rule 5 in the code on the server. Hiding the courier only in the browser would not be private.

**Be ready to answer**

- Which customers can see the courier, and from when to when?
- Why is no time shown for stop 2?
- Why must this privacy rule be on the server and not only on the page?

### Prompt 5: Noon Run screens for staff and courier

Branch: `feat/noon-run-screens`

```text
TASK 5: NOON RUN SCREENS FOR STAFF AND COURIER (US-41, US-42)

ABOUT THE PROJECT
FoodGO is a lunch pre-order web app for one area of Tunis (Lac 3 / Zone Industrielle Le Kram). Employees order before a morning deadline and the restaurant's own staff deliver at noon. Roles: customer, restaurant staff, delivery person (courier), administrator. Stack: Node.js 22.14+, Express 5, better-sqlite3, plain HTML/CSS/ES modules with no build step, node:test + supertest. API base: /api/v1.

RULES FOR THIS WHOLE TASK
- Read AI_CONTEXT.md first, then every file listed under READ. Follow the existing style.
- Layers: a route validates, calls one component and responds. Only src/repositories/ contains SQL. Only src/components/orderManagement.js changes an order's status, through src/domain/orderState.js.
- Repository methods on restaurant data take restaurantId as a required argument.
- Writes that belong together go in one repos.unitOfWork(). Publish events only after it commits (D-08).
- Errors: AppError with an existing code only (VAL-001 = 400, AUTH-002 = 403, NOT-FOUND = 404, DEL-001 and ORDER-001 = 409).
- Time comes from the injected clock on the server, never from the browser. Money is integer millimes inside the server.
- Frontend: put all server data through esc(). No inline event handlers (the CSP blocks them). No new dependency.
- Do not invent a business rule. If something is not in this prompt, AI_CONTEXT.md or docs/decisions/, stop and ask me.
- Do not touch unrelated code. Never skip, delete or weaken a test to make it pass.
- Do not commit, push or open a pull request. I do that after reading your changes.

BEFORE YOU EDIT: show me a short plan (files, new functions, tests) and wait for my OK.

READ
docs/decisions/0011-noon-run-and-lunch-clock.md, src/components/deliveryRuns.js, src/public/restaurant.html, src/public/js/restaurant.js, src/public/js/kitchen.js (packView, startAllBar), src/public/delivery.html, src/public/js/delivery.js, src/public/js/api.js, src/public/css/, docs/STYLE_GUIDE.md, test/integration/webUi.test.js.

CHECK FIRST: if POST /delivery/runs/:runId/location does not exist in deliveryRoutes.js, stop and tell me.

STAFF: in Kitchen Day, Pack view
- "Make a noon run" lets staff pick workplaces with checkboxes, put them in delivery order with Up and Down buttons (no drag and drop, so a keyboard works), and choose a courier from the restaurant's team.
- Only bags that can join are offered. Bags already assigned are not selectable.
- Before sending, show a summary: courier, number of stops, number of bags. Send orderIds in stop order.
- If the server refuses, show its message, which names the order, and keep the staff member's choices.
- Below, list today's runs with courier, "1 of 3 stops done", and "Change courier" while the run has not started.

COURIER: delivery page
- If there is a current run, show it above the single deliveries: stops in order, bags per stop with bag number, customer name label and cash to collect, and the total cash.
- Before leaving: one large "Start run" button. After: the current stop is open, later stops are visible but closed, finished stops are marked with text, not only colour.
- Each bag has "Delivered" and "Could not deliver". Reuse the existing confirm and fail flows, reasons and cash checkbox. Opening a bag shows today's detail view with the phone number.
- Location sharing for a run belongs to the run: it calls the run's location route and keeps going when the courier confirms a bag, opens a bag or goes back. It stops when the run is finished or the courier turns it off. Today stopSharing() runs after every step: keep that only for single deliveries.
- A bag that belongs to a run is not listed again under single deliveries. If the assignments API has no field for this, add runId to it and update openapi.yaml.

QUALITY
- Works at 360 px width, by keyboard, with visible focus and with reduced motion. Buttons say what they do.
- A burst of live events causes one refresh, as restaurant.js already does.

TESTS: extend test/integration/webUi.test.js in its existing style, plus an API test for any field you add.

NOT IN THIS TASK: the map with several stops, customer pages.

FINISH
- Test titles name the story and requirement IDs. Use createTestApp() from test/helpers.js. If a test moves the clock far ahead, sign in again: sessions expire.
- Update docs/CHANGELOG.md, docs/USER_GUIDE.md, docs/api/openapi.yaml if needed, US-41 and US-42 in the backlog.
- Add one row to the Log table in docs/ai/AI_USAGE_LOG.md: tool GitHub Copilot, prompt 5 of docs/ai/copilot-plan-noon-run-lunch-clock.md, what you produced. Leave "Human decisions" as "TODO: Ali" for me to fill in truthfully.
- Run npm run lint, npm run coverage, npm run traceability and ./scripts/update-structure.sh. Show me the real results. If something fails, say so.
- Then explain the change in simple words: what each new function does, why it is in that file, and what would go wrong without the main check.
```

**Check it yourself before the pull request**

- Use two browser windows, one as staff and one as the courier, and do a full run with three orders at two workplaces. Fail one bag on purpose.
- In the demo you do not have to wait for the deadline: use "Start preparing" on each order.
- Browsers allow location only on HTTPS or localhost. A phone opening your laptop's address will refuse it.
- Take screenshots for the pull request.

**Be ready to answer**

- What happens on the courier's screen when one bag cannot be delivered?
- What happens to the location when the run ends?
- Why Up and Down buttons instead of dragging?

### Prompt 6: Map with all stops, and the customer's stop

Branch: `feat/noon-run-map`

```text
TASK 6: MAP WITH ALL STOPS, AND THE CUSTOMER'S STOP (US-42, US-43)

ABOUT THE PROJECT
FoodGO is a lunch pre-order web app for one area of Tunis (Lac 3 / Zone Industrielle Le Kram). Employees order before a morning deadline and the restaurant's own staff deliver at noon. Roles: customer, restaurant staff, delivery person (courier), administrator. Stack: Node.js 22.14+, Express 5, better-sqlite3, plain HTML/CSS/ES modules with no build step, node:test + supertest. API base: /api/v1.

RULES FOR THIS WHOLE TASK
- Read AI_CONTEXT.md first, then every file listed under READ. Follow the existing style.
- Layers: a route validates, calls one component and responds. Only src/repositories/ contains SQL. Only src/components/orderManagement.js changes an order's status, through src/domain/orderState.js.
- Repository methods on restaurant data take restaurantId as a required argument.
- Writes that belong together go in one repos.unitOfWork(). Publish events only after it commits (D-08).
- Errors: AppError with an existing code only (VAL-001 = 400, AUTH-002 = 403, NOT-FOUND = 404, DEL-001 and ORDER-001 = 409).
- Time comes from the injected clock on the server, never from the browser. Money is integer millimes inside the server.
- Frontend: put all server data through esc(). No inline event handlers (the CSP blocks them). No new dependency.
- Do not invent a business rule. If something is not in this prompt, AI_CONTEXT.md or docs/decisions/, stop and ask me.
- Do not touch unrelated code. Never skip, delete or weaken a test to make it pass.
- Do not commit, push or open a pull request. I do that after reading your changes.

BEFORE YOU EDIT: show me a short plan (files, new functions, tests) and wait for my OK.

READ
docs/decisions/0009-gps-delivery-tracking.md, docs/decisions/0011-noon-run-and-lunch-clock.md, src/public/js/map.js, src/public/js/delivery.js, src/public/js/customer.js (orderCard, mountOrderTracking, applyLocationEvent, refreshRoute), src/public/css/, src/components/deliveryRuns.js, src/adapters/routingAdapter.js.

CHECK FIRST: if getTracking in src/components/deliveryTracking.js returns no stop field, stop and tell me.

COURIER
- Show one map for the run: the restaurant, a numbered pin for each stop, and the courier's own position. Use each workplace's position, never a customer's device position. Pins show the workplace name only: no customer names or phone numbers.
- Extend map.js without breaking createDeliveryMap for a single delivery. Share the code that loads the map library and creates pins.
- Draw the road route only from the courier (or the restaurant before leaving) to the current stop. Get it from the server with the existing routing adapter. Do not call any outside routing service.
- The stop list stays above or beside the map and is complete without it. If the map cannot load, or a workplace has no position, the run still works.

CUSTOMER
- Order on the way and stop is current: "You are the next stop", with the existing live map and time.
- Order on the way and stop is later: "On the way. You are stop 2 of 3", no courier position and no time.
- Single delivery (stop is null): exactly as today.
- When their stop becomes current, the page updates without a reload.

TESTS: a customer response never contains other customers' names or stops' workplaces; the run response for the map contains workplaces only in its position data; existing map tests pass.

NOT IN THIS TASK: suggesting the best stop order, predicted arrival times for later stops.

FINISH
- Test titles name the story and requirement IDs. Use createTestApp() from test/helpers.js. If a test moves the clock far ahead, sign in again: sessions expire.
- Update docs/CHANGELOG.md, docs/USER_GUIDE.md, docs/api/openapi.yaml if a response changed, US-43 in the backlog.
- Add one row to the Log table in docs/ai/AI_USAGE_LOG.md: tool GitHub Copilot, prompt 6 of docs/ai/copilot-plan-noon-run-lunch-clock.md, what you produced. Leave "Human decisions" as "TODO: Ali" for me to fill in truthfully.
- Run npm run lint, npm run coverage, npm run traceability and ./scripts/update-structure.sh. Show me the real results. If something fails, say so.
- Then explain the change in simple words: what each new function does, why it is in that file, and what would go wrong without the main check.
```

**Check it yourself before the pull request**

- Open one courier window and two customer windows, one per stop. Finish stop 1 and watch the second customer's page change.
- Turn off the network for the map and check that the stop list still works.

**Be ready to answer**

- What happens if the map does not load?
- Where does the route come from, and does it use live traffic? (No: it uses a saved road extract.)
- What personal data does the map show?

### Prompt 7: Lunch Clock on the server

Branch: `feat/lunch-clock-api`

```text
TASK 7: LUNCH CLOCK ON THE SERVER (US-44, US-45)

ABOUT THE PROJECT
FoodGO is a lunch pre-order web app for one area of Tunis (Lac 3 / Zone Industrielle Le Kram). Employees order before a morning deadline and the restaurant's own staff deliver at noon. Roles: customer, restaurant staff, delivery person (courier), administrator. Stack: Node.js 22.14+, Express 5, better-sqlite3, plain HTML/CSS/ES modules with no build step, node:test + supertest. API base: /api/v1.

RULES FOR THIS WHOLE TASK
- Read AI_CONTEXT.md first, then every file listed under READ. Follow the existing style.
- Layers: a route validates, calls one component and responds. Only src/repositories/ contains SQL. Only src/components/orderManagement.js changes an order's status, through src/domain/orderState.js.
- Repository methods on restaurant data take restaurantId as a required argument.
- Writes that belong together go in one repos.unitOfWork(). Publish events only after it commits (D-08).
- Errors: AppError with an existing code only (VAL-001 = 400, AUTH-002 = 403, NOT-FOUND = 404, DEL-001 and ORDER-001 = 409).
- Time comes from the injected clock on the server, never from the browser. Money is integer millimes inside the server.
- Frontend: put all server data through esc(). No inline event handlers (the CSP blocks them). No new dependency.
- Do not invent a business rule. If something is not in this prompt, AI_CONTEXT.md or docs/decisions/, stop and ask me.
- Do not touch unrelated code. Never skip, delete or weaken a test to make it pass.
- Do not commit, push or open a pull request. I do that after reading your changes.

BEFORE YOU EDIT: show me a short plan (files, new functions, tests) and wait for my OK.

GOAL
When a customer opens the app, the server tells the page which moment of lunch it is, so the page can show one clear message and one clear action.

READ
docs/decisions/0011-noon-run-and-lunch-clock.md (if it differs from this prompt, the ADR wins and you tell me), src/components/customerComponent.js, src/components/orderManagement.js (orderView, listOwnOrders), src/domain/deadline.js, src/domain/orderState.js, src/domain/closeReasons.js, src/api/routes/customerRoutes.js, src/repositories/orderRepository.js, src/repositories/restaurantRepository.js, src/context.js, test/helpers.js, test/integration/ordering.test.js, test/integration/orderEndStates.test.js.

DO
1. New file src/domain/lunchMoment.js: a small pure function. Input: today's orders and the customer's restaurants with their deadline info. Output: { code, orderId }. No database, no clock inside.
2. New file src/components/lunchClock.js, connected in src/context.js, and the route GET /customer/today.
3. The first matching row wins, so the most urgent order is shown first:
   ON_THE_WAY: an order is OUT_FOR_DELIVERY
   PACKED: an order is ASSIGNED
   PREPARING: an order is IN_PREPARATION
   ORDERED: an order is SUBMITTED (also after the deadline, while the kitchen has not started)
   DELIVERED: an order was delivered today
   ENDED: today's order was cancelled, rejected or failed; return its reason, and whether ordering is still open
   ORDERING_OPEN: no order today and at least one restaurant is open
   CLOSED: no order today and every restaurant is closed
   NO_RESTAURANT: no restaurant has registered this customer
   If two orders share a row, take the newest.
4. Response: serverTime, serviceDate, moment, orders (today's own orders in the existing orderView shape), restaurants (the existing listMyRestaurants shape) and usual. The bag number is given to the customer for their own order only if ADR-0011 says so, and only from ASSIGNED on.
5. usual follows ADR-0011: the last delivered order at a restaurant where the customer is still registered and eligible. Return the restaurant, the items with today's price, and the names of items that are now unavailable or removed. Return null if there is none. Never create an order.
6. A new repository query loads only today's orders. Do not load the whole history and filter it.
7. Noon Run may not be built yet. If orders carry a stop field, pass it on. If not, everything works without it.

TESTS
- Unit: one test per row, plus the order of the rows when a customer has two orders.
- Integration: one minute before the deadline, exactly at the deadline (closed) and one minute after.
- usual: price changed since then, one dish unavailable, one dish removed, customer no longer eligible, no history.
- A customer never sees another customer's order. Staff and couriers get 403.

NOT IN THIS TASK: screens, changing the deadline rules, placing an order automatically.

FINISH
- Test titles name the story and requirement IDs. Use createTestApp() from test/helpers.js. If a test moves the clock far ahead, sign in again: sessions expire.
- Update docs/CHANGELOG.md, docs/api/openapi.yaml, docs/architecture.md, AI_CONTEXT.md if it lists components, US-44 and US-45 in the backlog (server part only).
- Add one row to the Log table in docs/ai/AI_USAGE_LOG.md: tool GitHub Copilot, prompt 7 of docs/ai/copilot-plan-noon-run-lunch-clock.md, what you produced. Leave "Human decisions" as "TODO: Ali" for me to fill in truthfully.
- Run npm run lint, npm run coverage, npm run traceability and ./scripts/update-structure.sh. Show me the real results. If something fails, say so.
- Then explain the change in simple words: what each new function does, why it is in that file, and what would go wrong without the main check.
```

**Check it yourself before the pull request**

- Compare the function in `lunchMoment.js` with the list in the prompt, row by row.
- Call `/api/v1/customer/today` in `/api/docs` before ordering, after ordering, and after cancelling.

**Be ready to answer**

- What is a pure function, and why is this one easy to test?
- Why does the server choose the moment instead of the phone?
- What happens at exactly the deadline minute?

### Prompt 8: Lunch Clock screen

Branch: `feat/lunch-clock-screen`

```text
TASK 8: LUNCH CLOCK SCREEN (US-44, US-45)

ABOUT THE PROJECT
FoodGO is a lunch pre-order web app for one area of Tunis (Lac 3 / Zone Industrielle Le Kram). Employees order before a morning deadline and the restaurant's own staff deliver at noon. Roles: customer, restaurant staff, delivery person (courier), administrator. Stack: Node.js 22.14+, Express 5, better-sqlite3, plain HTML/CSS/ES modules with no build step, node:test + supertest. API base: /api/v1.

RULES FOR THIS WHOLE TASK
- Read AI_CONTEXT.md first, then every file listed under READ. Follow the existing style.
- Layers: a route validates, calls one component and responds. Only src/repositories/ contains SQL. Only src/components/orderManagement.js changes an order's status, through src/domain/orderState.js.
- Repository methods on restaurant data take restaurantId as a required argument.
- Writes that belong together go in one repos.unitOfWork(). Publish events only after it commits (D-08).
- Errors: AppError with an existing code only (VAL-001 = 400, AUTH-002 = 403, NOT-FOUND = 404, DEL-001 and ORDER-001 = 409).
- Time comes from the injected clock on the server, never from the browser. Money is integer millimes inside the server.
- Frontend: put all server data through esc(). No inline event handlers (the CSP blocks them). No new dependency.
- Do not invent a business rule. If something is not in this prompt, AI_CONTEXT.md or docs/decisions/, stop and ask me.
- Do not touch unrelated code. Never skip, delete or weaken a test to make it pass.
- Do not commit, push or open a pull request. I do that after reading your changes.

BEFORE YOU EDIT: show me a short plan (files, new functions, tests) and wait for my OK.

READ
docs/decisions/0011-noon-run-and-lunch-clock.md, src/components/lunchClock.js, src/public/customer.html, src/public/js/customer.js, src/public/js/api.js (sunTrack, statusChip, onLiveEvents), src/public/css/, docs/STYLE_GUIDE.md, docs/USER_GUIDE.md, test/integration/webUi.test.js.

CHECK FIRST: if GET /customer/today does not exist, stop and tell me.

DO
1. Add a "Today" view as the customer's first page. Keep Restaurants and My orders as they are.
2. One large card shows the moment, with one main action:
   ORDERING_OPEN with a usual: "Your usual?", the dishes, time left. Action: "Fill my cart". Second link: "See the menus".
   ORDERING_OPEN without a usual: "What's for lunch?", time left. Action: "See the menus".
   ORDERED: "You're set for noon". Action: "Cancel order" only while cancellable is true, using the existing two-tap cancel.
   PREPARING: "Your lunch is being prepared". No action needed.
   PACKED: "Packed and waiting to leave", with the bag number if the server sends it.
   ON_THE_WAY: the stop message if there is a stop field, otherwise "On the way". Action: "See the map", which opens the existing map in My orders.
   DELIVERED: "Enjoy your lunch".
   ENDED: what happened and the reason. Action: "Order again" only if ordering is still open.
   CLOSED: "Ordering is closed for today". Action: "See the menu".
   NO_RESTAURANT: reuse the existing empty message.
3. If there are more orders today, list them in small rows under the card.
4. "Fill my cart" opens that restaurant's menu, puts the available dishes in the cart at today's prices, and says which dishes were left out. The customer still reviews and places the order. If the cart already has something in it, ask before replacing it, on the page and not with confirm(). If the usual's restaurant is closed, do not offer the button.
5. Refresh on live events, when the page becomes visible again, when the connection returns, and when the time left reaches zero. The countdown on screen is only a display: ask the server again at zero.

QUALITY
- Reuse the existing colours, fonts and components. Works at 360 px width.
- By keyboard, with visible focus. Announce a new moment once in a polite live region, not every minute of the countdown. No movement with prefers-reduced-motion.
- While loading, show a quiet placeholder. On error, show a message and "Try again".

TESTS: extend test/integration/webUi.test.js in its existing style.

NOT IN THIS TASK: push notifications, automatic ordering, changes to checkout.

FINISH
- Test titles name the story and requirement IDs. Use createTestApp() from test/helpers.js. If a test moves the clock far ahead, sign in again: sessions expire.
- Update docs/CHANGELOG.md, docs/USER_GUIDE.md, README.md if it lists features, US-44 and US-45 in the backlog.
- Add one row to the Log table in docs/ai/AI_USAGE_LOG.md: tool GitHub Copilot, prompt 8 of docs/ai/copilot-plan-noon-run-lunch-clock.md, what you produced. Leave "Human decisions" as "TODO: Ali" for me to fill in truthfully.
- Run npm run lint, npm run coverage, npm run traceability and ./scripts/update-structure.sh. Show me the real results. If something fails, say so.
- Then explain the change in simple words: what each new function does, why it is in that file, and what would go wrong without the main check.
```

**Check it yourself before the pull request**

- Go through every moment with a demo customer: order, start preparing, assign, start delivery, deliver. Then cancel one and reject one.
- Mark a dish unavailable and check that "Fill my cart" leaves it out and says so.
- Use the page once with only the keyboard. Take screenshots for the pull request.

**Be ready to answer**

- Why does "Your usual" fill the cart instead of ordering?
- What happens if the phone's clock is wrong, or if the phone loses its connection?
- Is this feature AI? (No. It is a set of fixed rules.)

## When everything is merged

- Update your row in `docs/ACADEMIC_HONESTY_STATEMENT.md` with what you did and which AI you used.
- Say in the log that this plan was written by Claude at Hamza's request, and that you ran it with Copilot.
- At the defense, do not claim that one trip reduces traffic. We have not measured that. You can say it is designed to reduce the number of trips.
