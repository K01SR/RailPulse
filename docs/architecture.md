# How Sentinel works

Sentinel answers three distinct questions for each booking. Did the HTTP request return successfully? Did the payment ledger record money being captured? Did the ticket ledger record issuance by the agreed deadline? A green response can coexist with a missing ticket, so each question has its own evidence.

## Component map

```mermaid
flowchart LR
    Player[React playground] --> Booking[Fastify booking]
    Booking -->|Charge fare| Payment[Fastify payment]
    Payment -->|Signed confirmation| Booking
    Booking -->|Issue or resolve ticket| Ticket[Fastify ticketing]
    Booking --> DB[(PostgreSQL)]
    Payment --> DB
    Ticket --> DB
    Worker[Assurance worker in booking process] --> DB
    Worker --> SDK[Sentinel contract SDK]
    Booking --> OTLP[OpenTelemetry via Toxiproxy]
    Payment --> OTLP
    Ticket --> OTLP
    OTLP --> Collector[OpenTelemetry Collector]
    Collector --> Tempo[Tempo]
    Collector --> Loki[Loki]
    Collector --> Prometheus[Prometheus]
    Booking -->|Metrics scrape| Prometheus
    Payment -->|Metrics scrape| Prometheus
    Ticket -->|Metrics scrape| Prometheus
    Prometheus --> Grafana
    Loki --> Grafana
    Tempo --> Grafana
```

The three Fastify roles use the same image and run as separate processes. Booking serves the browser and hosts the assurance loop. Payment records charges and delivers signed confirmations. Ticketing owns the issuance and refund decisions. All three share one PostgreSQL database in this lab. The [Compose file](../compose.yaml) defines their wiring.

## A successful booking

1. The browser sends the station, channel, and scenario to Booking. Booking writes a UUID, simulated fare, travel expiry, and originating trace context.
2. Booking calls Payment over HTTP. Payment writes the captured fare, a contract job due three seconds after capture, and a confirmation outbox entry in one PostgreSQL transaction.
3. Payment calls the booking webhook. Booking validates the signature, confirms that the payment row exists, records the delivery event, and calls Ticketing.
4. Ticketing locks the booking, verifies the amount and expiry, and stores a ticket. The response travels back to the browser. Booking records the HTTP status separately.
5. When the job is due, the worker reads PostgreSQL and verifies whether a ticket exists and when it was issued. The deadline check stores a finding independently of the response.

## A silent failure

In `missing-ticket`, the ticket service acknowledges the request and records an acknowledgement event without creating the ticket row. Booking still returns HTTP 200. The worker later sees the captured payment and the missing ticket, stores a violation, and emits a separate investigation trace. In `phantom-ticket`, a `ticket.issued` event is present as well. The missing authoritative row still produces a breach.

The default contract is `ticket-purchase`: a captured payment must be followed by a ticket within **3 seconds**. The authoritative payment timestamp starts the clock even if `payment.confirmed` was never delivered. The correlation key is the booking UUID. The **10-minute travel window** controls what action is safe after a failure. The expired-travel fault shortens that travel window to two seconds.

| Finding | Meaning |
| --- | --- |
| `inactive` | The evaluator has no authoritative trigger timestamp. |
| `pending` | A trigger exists and the deadline has yet to elapse. |
| `unknown` | Outcome evidence is stale or unavailable. The worker schedules another check. |
| `verified` | The evidence confirms an outcome. In the worker, an available outcome timestamp must also meet the deadline. |
| `violated` | Fresh evidence shows a missing outcome after the deadline, or the worker has an outcome timestamp later than the deadline. |

The booking API's `assurance` object describes the current evidence. The durable `job_state` and `detected_at` describe the historical decision. A late ticket can therefore appear verified today and still have a recorded deadline breach.

## Source map

| Location | Responsibility |
| --- | --- |
| [`services/main.ts`](../services/main.ts) | Fastify request handling and role startup |
| [`services/operations.ts`](../services/operations.ts) | Booking, payment, webhook delivery, ticket issuance, and refunds |
| [`services/assurance.ts`](../services/assurance.ts) and [`services/recovery.ts`](../services/recovery.ts) | Durable job adapters and recovery execution |
| [`services/db.ts`](../services/db.ts) and [`services/schema.sql`](../services/schema.sql) | Schema and queries for evidence and aggregates |
| [`services/monitor.ts`](../services/monitor.ts) and [`services/telemetry.ts`](../services/telemetry.ts) | Reconciliation scheduling, probes, metrics, and OpenTelemetry |
| [`packages/sdk`](../packages/sdk/README.md) | Contract evaluator and storage-agnostic worker orchestration |
| [`apps/playground/src.tsx`](../apps/playground/src.tsx) | Simulation controls, live totals, and transaction evidence |

Continue with [ledger and recovery](ledger-and-recovery.md) for the transaction boundaries and failure handling.
