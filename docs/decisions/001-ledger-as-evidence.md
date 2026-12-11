# ADR 001 · Use the ledger as business evidence

**Status** Accepted for v0.2.

## Context

A successful checkout response or ticket-issued event can appear when no ticket insert occurred. The lab also needs meaningful verification during telemetry downtime.

## Decision

Evaluate contracts using authoritative trigger and outcome records. Keep HTTP responses, reported events, and operational telemetry for diagnosis. Treat stale snapshots and unavailable evidence as unknown and retry. Retain a historical breach if a ticket arrives after its deadline.

## Alternatives and consequences

Alerting from HTTP or events alone is easy to wire up but cannot confirm a business result independently. Querying authoritative records lets the worker detect contradictions even when telemetry is interrupted. It requires an integration-specific adapter, freshness rules, and care when querying systems under load. The SDK stays independent of the database.
