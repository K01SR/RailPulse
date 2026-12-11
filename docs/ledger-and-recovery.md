# Ledger, jobs, and recovery

PostgreSQL records what happened even when telemetry delivery is interrupted. Money is stored in integer paise. The standard simulated fare is 1,500 paise (₹15).

## Data model

| Record | What it stores |
| --- | --- |
| `bookings` | UUID, optional request key, station, channel, fault, expected fare, timestamps, recorded HTTP status, and original trace/span IDs |
| `payments` | One captured payment per booking, with amount and capture time |
| `tickets` | One issued ticket per paid booking, with issue time and recovery flag |
| `refunds` | One simulated refund per paid booking, with amount and time |
| `events` | Ordered, timestamped reports such as `payment.confirmed` or `recovery.completed`. Duplicate deliveries can produce multiple events. |
| `payment_outbox` | Confirmation delivery state, attempt count, lease, and last error |
| `assurance_jobs` | When a paid booking is due for checking, its current result, and check attempts |
| `violations` | The first persisted breach, detection timestamp, and investigation trace ID |
| `recovery_jobs` | Optional automatic resolution queue, lease, attempts, and last outcome |

The payment, ticket, refund, assurance job, and violation records each have unique identifiers per booking. Issuance and refund are in separate tables. Their mutual exclusion comes from the ticket service taking the same booking row lock and checking both tables before writing. The database schema alone does not exclude a conflicting direct SQL write to the other table. [Schema](../services/schema.sql)

## Retries and durable dispatch

- **Checkout retry.** Repeat the same `Idempotency-Key`, station, channel, and fault to get the original booking ID. While the first request is in progress the replay can return HTTP 202. Different input with the same key returns 409. A replay returns the saved response when there is one and does not initiate a new charge.
- **Confirmation retry.** Payment writes its outbox entry in the payment transaction. In the normal path it delivers the webhook immediately. The worker can claim up to 10 due rows per pass with `FOR UPDATE SKIP LOCKED` and a 10-second lease. A failed dispatch retries, and a third failed outbox attempt records `dead`. A delivered webhook can be replayed, so the receiver and ticket write must tolerate duplicates.
- **Intentional loss.** The lost-response and missing-webhook faults create suppressed outbox records to keep the demo failure observable. The outbox-replay fault skips the foreground delivery but leaves a pending job. An early confirmation arriving before capture records `payment.confirmation_deferred`; the out-of-order scenario sends another confirmation after capture.

An HTTP timeout is ambiguous. A charge or ticket may have committed before the sender lost its response. Use the booking ID and read the evidence before deciding on a new action.

## How deadline checks survive a restart

The Booking process applies [the schema](../services/schema.sql), backfills jobs for existing payments without jobs, and starts a one-second scheduler. Existing ticket and violation rows inform the backfill result. In each tick the worker can drain up to ten batches of up to 100 candidates, subject to database throughput.

The adapter locks a due job with `FOR UPDATE SKIP LOCKED` and locks its booking before reading evidence. It updates the completed check and inserts any violation in the same transaction. A restart leaves the due row in PostgreSQL. Unknown evidence is rescheduled two seconds later. The five-second freshness limit applies to the evidence snapshot observation time. It does not measure the age of the original payment.

A late ticket can close the passenger incident while preserving the historical violation. The worker treats a known issue time strictly later than the deadline as a breach. A timestamp equal to the deadline is on time.

## How recovery makes a decision

The playground calls `POST /api/bookings/{id}/recover`. A missing ticket needs a persisted violation before manual recovery can run. An already issued ticket can be read back through the same action. The ticket service checks that the captured amount matches the expected fare under the booking lock.

| Evidence or condition | Result |
| --- | --- |
| Correct payment, no ticket or refund, travel window open | Write one ticket using the existing payment. |
| Correct payment, no ticket or refund, travel window expired | Write one simulated refund. The action can still be called `recover`; it chooses the appropriate result. |
| Ticket or refund already exists | Return the existing resolution without a second financial or ticket write. |
| Amount mismatch | Refuse issuance and record an escalation event on recovery. |
| No qualifying capture | Refuse issuance or refund. |
| Explicit early refund request | Refuse unless the `refund-race` scenario is active. That scenario deliberately allows both actions to compete. |

With `SENTINEL_AUTO_RECOVER=1`, a newly detected missing ticket also creates a recovery job. Older violations are not automatically enqueued by switching this option on. The queue claims up to ten jobs per pass and uses a 15-second lease. A successful response completes the job. Retryable server errors can take up to three attempts before escalation; client-side business rejections escalate. The booking ID remains the identity across attempts.

All payments and refunds are simulated ledger writes. The lab has no external payment provider, distributed transaction across independent databases, or refund settlement integration.
