# Observability and investigation

## Where each signal comes from

- **Ledger evidence** comes from PostgreSQL. The playground reads it with `GET /api/state` and `GET /api/bookings/{id}`.
- **Metrics** come from Fastify and the assurance monitor through `/metrics`, plus Collector self-monitoring and derived metrics. Prometheus scrapes the application endpoints, Collector port 8888, and derived metrics on port 8889 every two seconds.
- **Logs** are emitted through the OpenTelemetry logger, reach the Collector through Toxiproxy, and are forwarded to Loki. The persisted `events` table remains separate from these operational logs.
- **Traces** carry HTTP context across Booking, Payment, and Ticketing. Collector sends retained traces to Tempo. A detected breach starts an `assurance.violation` trace with a span link to the original booking when its stored context is valid. Resolution uses a separate critical trace.

## What the dashboard numbers mean

| Measure | Calculation |
| --- | --- |
| Transactions | Count of booking rows. |
| HTTP success | Recorded 2xx responses divided by bookings with a recorded response status. |
| Verified fulfilment | Issued tickets divided by captured payments. Late tickets count toward current fulfilment, while their historical deadline breach remains recorded. A refund resolves the incident without adding a ticket. |
| Affected bookings | Captured payments with neither a ticket nor a refund, including ones still within the contract window. |
| Unresolved money | Sum of captured amounts for affected bookings, in paise. The UI and executive dashboard display rupees. |
| Historical violations vs. open violations | Stored violations are historical. Open violations exclude bookings that have since received a ticket or refund. |
| Overdue obligation time | Sum of time beyond the contract deadline across unresolved paid bookings. |
| Mean incident resolution time | Average detection-to-recovery or detection-to-refund duration for the resolved violations included by the query. |
| Unknown and queued checks | Unknown records had unavailable or stale evidence. Queued checks include jobs waiting for their first check or a retry. |

Booking ledger totals are cumulative. Prometheus rate panels use their own time windows. Direct requests and worker outcomes can change at different times because each dashboard has its own query and refresh interval.

## Grafana workflow

| Dashboard | Use |
| --- | --- |
| [Executive overview](http://localhost:3030/d/executive) | Compare HTTP and verified fulfilment, then review exposure and filter station impact by line, station, or channel. |
| [Transaction investigation](http://localhost:3030/d/investigation) | Enter a booking UUID for Loki, inspect violation exemplars, and find critical traces. |
| [Service health](http://localhost:3030/d/service-health) | Request rate, 5xx errors, p95 request latency, in-flight requests, and service edges. |
| [Assurance engine](http://localhost:3030/d/assurance) | Open violations, database reconciliation freshness, queue state, exporter failures, and burn rate. |
| [RailBench](http://localhost:3030/d/railbench) | Scenario HTTP outcomes, detected and recovered bookings, and trace retention metrics. |

Start with an alert or the evidence panel. Copy the booking UUID. Use these queries in Grafana Explore with the matching data source:

```promql
sentinel_ledger{job="booking", measure="open_violations"}
```

```logql
{service_name=~"booking|payment|ticketing"} | booking_id="<booking-uuid>"
```

```traceql
{ span.booking.id = "<booking-uuid>" }
```

Loki's trace ID derived field links a log to Tempo. Tempo's trace-to-log configuration queries Loki with the service and trace context. The violation counter attaches the investigation trace ID as an exemplar when available. The booking UUID correlates business evidence across separate traces. [Data source provisioning](../observability/grafana/provisioning/datasources/sentinel.yaml)

## Alerts and telemetry health

| Alert | Trigger |
| --- | --- |
| Paid bookings remain unfulfilled | Open contract violation count is positive. |
| Telemetry pipeline degraded | One or more monitored endpoints or the OTLP proxy are down, or Booking's scrape target is down. |
| Assurance reconciliation is stale | Last successful reconciliation is more than five seconds old. |
| Contract error budget burning quickly | Both the one-minute and five-minute breach ratios exceed six times the error budget for the 99% objective. Meaningful ratios require completed checks. |

The Grafana rules evaluate on a ten-second interval and use configured hold times. They are provisioned for local investigation. External notification delivery is not configured. The independent probes check readiness and proxy state. They do not prove that every span or log was delivered. Use exporter failures, queue utilization, sampler early drops, and actual queries when investigating a partial pipeline failure.

## Selective trace retention

The Collector splits incoming traces before the tail sampling decision. One branch generates service graphs and span metrics. A second branch waits eight seconds, then keeps marked Sentinel investigation or recovery traces, error traces, traces at least 750 ms long, and a probabilistic sample of healthy traces. The default healthy rate is 100% for demo convenience. Under a 5% healthy policy the overall retention rate can exceed 5% because the critical policies also retain traces. [Collector configuration](../observability/collector.yaml)

A late breach can create its own investigation trace even after the original trace is discarded. The span link can identify the original trace but cannot restore the missing spans. The evidence record still supports diagnosis. The playground estimator calculates expected trace counts for chosen traffic assumptions. It does not predict bytes, storage charges, or actual retention. Use the [measured run](../railbench/reports/product-expansion.md) for observed results.
