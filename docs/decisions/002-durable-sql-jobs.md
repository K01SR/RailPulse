# ADR 002 · Persist obligations and retry work in PostgreSQL

**Status** Accepted for v0.2.

## Context

Capture and confirmation can fail independently. A process can restart before it evaluates a new obligation. A recovery should also serialize against a competing refund.

## Decision

Write the payment, assurance job, and confirmation outbox entry together in PostgreSQL. Use bounded claims and leases for background dispatch. Use a shared booking lock plus unique records when issuing or refunding.

## Alternatives and consequences

In-memory scheduling would be simpler but can lose work on restart. A broker adds delivery infrastructure and still needs an atomic handoff from the ledger. SQL keeps the lab easy to start and demonstrates the invariant in one database. Delivery can repeat, so workers need idempotency. The design does not establish atomicity across independent payment providers or databases.
