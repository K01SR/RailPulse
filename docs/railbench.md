# RailBench and benchmark methodology

RailBench exercises the running services and verifies persisted evidence. k6 reports HTTP behavior, and SQL independently scores whether the expected business outcome happened. Use a dedicated lab for fault tests and high-volume traffic. The restart check stops Booking in the targeted Compose project; the mixed workload creates real records in its lab database.

| Workload | Command | Purpose |
| --- | --- | --- |
| Scenario suite | `docker compose --profile bench run --rm k6` | Check injected faults, duplicate prevention, evidence freshness, recovery, and telemetry interruption. |
| Rush hour | `docker compose --profile bench run --rm k6 run /bench/rush-hour.js` | Exercise steady normal traffic. Default is 10 bookings per second for 15 seconds. |
| Mixed precision workload | `docker compose --profile bench run --rm -e TRANSACTIONS=10000 k6 run /bench/precision.js` | Run a fixed booking count with a silent fault every twentieth request. Default is 1,000 transactions and ten virtual users. |
| Restart check | `./railbench/restart-worker.sh` | Kill Booking, restart it after the deadline, and check that it resumes persisted work. Requires `curl` and `jq`. |
| Sampling comparison | `COMPOSE_PROJECT_NAME=sentinel-benchmark ./railbench/compare-retention.sh` | Compare full and 5% healthy trace retention against the same dedicated stack. |

Start the lab first. If it uses a named Compose project, use that same project for the test commands. The comparison script recreates that project's Collector twice and leaves it at 5% healthy sampling. Set `GRAFANA_URL` for an alternate Grafana port. Keep the project free of unrelated traffic and pending outbox retries during measurement.

## Measure detection separately from HTTP

The mixed k6 test requires each request to return HTTP 200 with a real booking ID. Record a database timestamp immediately before the workload. Then let the three-second deadline pass and wait for the worker to catch up before scoring.

```sh
since=$(docker compose exec -T postgres psql -U sentinel -Atc 'SELECT clock_timestamp()')
docker compose --profile bench run --rm -e TRANSACTIONS=10000 k6 run /bench/precision.js
# Wait until the measured cohort's queued checks are complete.
docker compose exec -T postgres psql -U sentinel -v "since=$since" < railbench/accuracy.sql
```

The SQL scorer includes the mixed workload's normal and missing-ticket cases. It joins payment, ticket, and violation records.

- **Actual breach.** A captured payment has no ticket or the ticket was issued later than three seconds after capture.
- **Detected breach.** The booking has a persisted violation row.
- **Precision and recall.** Precision divides true positives by all detections. Recall divides true positives by all actual breaches.
- **Detection delay.** The detection timestamp minus the business deadline. This differs from request latency and Grafana alert timing.
- **Trace retention.** The comparison subtracts Collector counters before and after each cohort. It counts trace IDs and verifies the incoming booking-to-payment edge count. For runs up to 2,000 transactions it also checks each investigation span in Tempo.

## Measured results

| Run | Result |
| --- | --- |
| Fault suite | 54 of 54 checks passed across 15 fault scenarios. The process restart test passed separately. |
| Selective retention comparison | 123 of 1,050 traces retained, an 88.3% reduction. All 50 investigation traces remained available, and the pre-sampling dependency count still showed all 1,000 booking-to-payment edges. |
| 10,000-booking mixed workload | 10,000 HTTP 200 responses, 9,500 on-time tickets, and all 500 missing tickets detected with zero false positives. Detection p95 was 0.807 seconds after the deadline; end-to-end request p95 was 84.83 ms. |

The [v0.2 measurement report](../railbench/reports/product-expansion.md) gives settings and results for both retention modes. The [earlier Compose report](../railbench/reports/local-compose.md) records a smaller workload on the previous release. The 100,000-transaction target and isolated added SDK latency remain unverified. Trace counts do not establish a reduction in stored bytes.
