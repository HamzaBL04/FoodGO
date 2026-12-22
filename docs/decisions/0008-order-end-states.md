# 8. Orders can end without delivery: cancel, reject, failed delivery

- **Status:** Accepted by Hamza Ben Labiedh on 21 Dec 2026. **Ali Chamakh and Mohamed Krid have not confirmed it yet**; their review of the pull request that implements it is that confirmation.
- **Date:** 2026-12-21

## Context

Until now an order could only move forward: SUBMITTED → IN_PREPARATION → ASSIGNED → OUT_FOR_DELIVERY → DELIVERED. The specification leaves cancellation, restaurant rejection and failed delivery open (spec §19.7, approval required: cancellation, cancellation deadline, restaurant rejection, failed delivery handling, refunds), and `AI_CONTEXT.md` told every assistant not to invent them. So a customer could not take back an order, a restaurant could not refuse one it could not cook, and a courier had no way to record a delivery that did not happen. Those are the first gaps a user or an examiner meets.

No real restaurant or customer was consulted. The rules below are the team's own position, chosen to match FoodGO's central idea: the ordering deadline is the moment the restaurant commits to cooking.

## Decision

| Question | Rule |
|---|---|
| Who can cancel, and until when? | The customer, for their own order, while it is still SUBMITTED and its deadline (the snapshot stored on the order, D-04) has not passed. At exactly the deadline it is refused, as for ordering (U-8). The server clock decides. |
| Who can reject, and until when? | The restaurant's staff, while the order is SUBMITTED or IN_PREPARATION, before a delivery person is assigned. |
| Reject reason | Required, from a short list (sold out, kitchen closed, outside the delivery area, other) plus an optional note of up to 200 characters. The customer sees both. |
| Payment after cancel or reject | E-payment is refunded through the payment adapter (REFUNDED). Cash is marked VOID: nothing was collected. If the provider refuses the refund, the cancel or reject is rolled back. |
| Who records a failed delivery? | Only the assigned delivery person, only while the order is OUT_FOR_DELIVERY, with a reason from a short list (customer unreachable, not at the workplace, could not get into the building, other) and an optional note. |
| After a failed delivery | The order ends in DELIVERY_FAILED. The payment is left as it is (cash: not collected; e-payment: still paid). The administrator sees the order on the monitor. |
| Notifications | The customer gets the existing status notification for each end state. |
| Forecast | Cancelled and rejected orders are left out of the forecast input because they were never cooked. Failed deliveries stay in, because the food was made. |

Three new end states are added to `src/domain/orderState.js` (CANCELLED, REJECTED, DELIVERY_FAILED); nothing leaves them. The reason lists live in `src/domain/closeReasons.js`, and migration 004 adds `closed_reason_code`, `closed_reason_note` and `closed_at` to `orders`.

## Still open

- How a real provider refunds (delay, fees) depends on choosing one (spec open question: supported Tunisian payment providers). The sandbox only records the refund.
- What happens after a failed delivery: re-delivery, re-assignment, refunding an e-payment, who pays for the food (spec open questions: failed delivery handling, payment success followed by delivery failure).
- Whether a customer may cancel after the restaurant has started preparing before the deadline.
- Whether rejecting many orders should alert the administrator.

## Consequences

- The three most visible missing actions now exist, and each is guarded in one place (the State pattern), so no caller had to change.
- The restaurant board and the admin monitor show closed orders; the board's count and total leave out cancelled and rejected orders.
- We committed to refund e-payments on cancel and reject. With a real provider, that may have a cost.
- These are team rules, not stakeholder-validated rules. If interviews with restaurants ever happen, this ADR should be revisited.
