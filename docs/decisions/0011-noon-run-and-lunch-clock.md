# 11. Noon Run and Lunch Clock

- **Status:** Accepted for planning (recorded at user instruction; team sign-off pending ? see Agreed by line).
- **Date:** 2026-12-23

## Context

Lunch delivery is still handled one order at a time: each order gets its own delivery assignment and courier trip. Staff need to group today's bags into one courier round, and customers need a home screen that shows the right moment of the day (order, wait, on the way, enjoy).

This ADR records the team decisions for the Noon Run and Lunch Clock plan (`docs/ai/copilot-plan-noon-run-lunch-clock.md`) before implementation.

## Team decisions

| # | Decision | Reason (from plan) | Who agreed / when |
|---|---|---|---|
| 3 | A stop is a **workplace**. | The app knows workplaces; it does not know buildings. | Ali Chamakh (user-directed to proceed; Hamza & Mohamed sign-off pending) ? 2026-12-23 |
| 4 | Only orders being prepared (**IN_PREPARATION**) can join a run. | They have a bag number and the customer can no longer cancel. | Same as above |
| 5 | If one order cannot be assigned, **nothing is assigned** and staff see which order. | Nobody has to guess what is half done. | Same as above |
| 6 | Staff can change the courier of the **whole run** until it leaves. | Couriers get sick or delayed; impossible today. | Same as above |
| 7 | The courier confirms or fails **each bag separately**. | Cash and failed deliveries belong to one bag. | Same as above |
| 8 | Staff set the order of the stops **by hand**. | The map could suggest an order later. | Same as above |
| 9 | During a run a customer always sees **"stop X of Y"**. They see live position and time **only when their stop is the next one**. | Live ETA assumes a direct trip; showing other stops leaks other customers' locations (BR-15). | Same as above |
| 10 | "Your usual" is the customer's **last delivered order**. | Easy to explain; needs no guessing. | Same as above |
| 11 | A courier has **at most one unfinished run** at a time. | The courier page always knows which run to show. | Same as above |
| 12 | Customers see their **own bag number** once the order is packed. | They can find their bag; today only staff/couriers see it. | Same as above |

## Technical choices (proposed by this plan)

- A run groups **existing delivery assignments**. It does not replace them, and single-order delivery keeps working as today.
- A stop is **all the bags of one run that go to one workplace**.
- Progress ("2 of 3 stops done") is **calculated from the assignments**, never stored.
- A bag inside a run leaves with the run, so the single "start delivery" route refuses it.
- No extra tracking channel: live courier location reuses the existing delivery location/tracking path (ADR-0009) with run/stop privacy rules.
- Lunch Clock is built from existing server data (no client-side guessing).

## Consequences

- Noon Run builds on existing delivery assignment/order flow (not a new delivery model).
- BR-15 privacy is preserved: customers see only their own stop details; live position/ETA only when their stop is next.
- Because Hamza/Mohamed sign-off is pending, these decisions must be confirmed before implementation PRs are merged.

## Still open

- Exact run data model and API shape (Prompt 3).
- Run assignment/reassignment UI details (Prompt 5).
- Multi-stop map behavior (Prompt 6).
- Lunch Clock edge cases and final copy (Prompts 7-8).
