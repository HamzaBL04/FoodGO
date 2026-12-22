# 10. Kitchen Day: starting all orders at once, and bag labels

- **Status:** Accepted by the team on 22 Dec 2026. Hamza Ben Labiedh reported that he, Ali Chamakh and Mohamed Krid all agree. Their agreement was not written down separately; the review of the pull request that implements this adds to it.
- **Date:** 2026-12-22

## Context

After the deadline a restaurant has to press "Start preparing" once per order, then work out by hand which bag goes to which workplace. Doing it for all orders together raises two questions the specification does not answer, and `AI_CONTEXT.md` tells every assistant not to invent rules:

1. Starting an order ends the customer's right to cancel it (ADR-0008). When may staff do that to every order at once?
2. A label on a bag can be read by anyone in the building. What may it show (BR-15)?

No restaurant was consulted.

## Decision

| Question | Rule |
|---|---|
| When can all orders be started together? | Only after the deadline, on the server clock. At exactly the deadline it is allowed, as ordering is then closed (U-8). |
| What does a label show? | First name and initial, workplace, bag number, dishes, and the cash to collect (or "Paid"). No phone number and no full name. |

How the code applies these rules (design choices, not team rules):

- **An order's own deadline counts too.** Each order stores the deadline the customer was shown (D-04). If staff move the deadline earlier, "start all" still waits for the latest stored deadline of the waiting orders, so nobody loses a cancellation they were promised.
- **All or none.** The orders start in one transaction. If one cannot start, none does and no customer is notified.
- **Same path as one order.** Every order goes through `applyTransition` and the State pattern, so nothing skips a step.
- **Bag numbers** (migration 008) are given when the kitchen starts an order, or when staff assign it directly. They count from 1 per restaurant and per day. A rejected order keeps its number, so a printed label is never wrong. A unique index in the database refuses duplicates.
- **The server shortens the name.** The packing route never sends the phone number or the full name, so a page cannot print them by mistake.

Starting a single order before the deadline stays possible, as before.

## Still open

- Questions 3 to 10 of the feature plan (delivery runs and the customer's home screen).
- Label size. The page prints two labels per row on A4. A real label printer has not been tried.

## Consequences

- Staff and couriers now see a bag number on the order. Customers do not.
- A bag that is rejected leaves a gap in the numbers. That is intended.
