# Sentinel v0.2 local measurements

## Fault lab

The expanded k6 suite passed 54 checks across 15 fault scenarios, including an OTLP network outage. A separate Compose test killed the booking and assurance process before the contract deadline and verified that the violation was detected after restart. The checks exercise checkout idempotency, outbox replay, wrong amounts, stale evidence, a ticket-issued event without a ticket record, late issuance, lost recovery responses, and concurrent refund and issuance.

## Retention comparison

Two runs each sent 1,000 bookings through the same local Compose stack with 10 k6 VUs. Every twentieth booking exercised the silent ticket fault. No other booking traffic ran during the comparison. PostgreSQL independently scored detection from payment, ticket, and violation timestamps.

| Measurement | Full export | 5% healthy sampling |
| --- | ---: | ---: |
| Booking requests with HTTP 200 | 1,000 | 1,000 |
| Missing tickets detected | 50 of 50 | 50 of 50 |
| False positives | 0 | 0 |
| Detection p95 after deadline | 0.886 s | 0.789 s |
| Request p95 | 43.18 ms | 39.52 ms |
| Trace IDs received by Collector | 1,050 | 1,050 |
| Traces retained | 1,050 | 123 |
| Investigation traces found in Tempo | 50 of 50 | 50 of 50 |
| Booking → payment edges counted before sampling | 1,000 | 1,000 |

Selective retention reduced the trace count by 88.3% in this comparison. The 5% policy applies to healthy traffic. The two runs used different trace IDs, and the healthy selection varies between runs. The counts measure trace objects instead of stored bytes. The request timing measures end-to-end latency and does not isolate SDK overhead.

Run `railbench/compare-retention.sh` to repeat the comparison.

## 10,000-booking mixed workload

A separate selective-sampling run completed 10,000 checkout requests with HTTP 200. PostgreSQL showed 9,500 on-time tickets and 500 paid bookings without a ticket. Sentinel found all 500 with zero false positives and zero false negatives. Detection p95 was 0.807 seconds after the contract deadline and request p95 was 84.83 ms. The k6 workload itself ran for 35.9 seconds.

These figures apply to the tested local workload and fault mix. The 100,000-transaction target and a controlled measurement of added SDK latency remain open.
