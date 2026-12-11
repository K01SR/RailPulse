# Local Compose verification

The synthetic workload ran against all three services and the PostgreSQL ledger. The fault suite passed 25 of 25 checks, including concurrent recovery, duplicate webhook delivery and reconciliation during an OTLP outage.

The final local rush-hour run delivered 151 successful bookings at approximately 10 requests per second over 15 seconds. k6 reported 96.23 ms request p95 and zero dropped iterations. This is end-to-end latency on the development machine. It does not measure SDK overhead or establish a capacity limit.

Run the same profiles using the commands in the root README.

The browser smoke check completed silent failure and recovery on a desktop viewport and checked for overflow at 375 px. A Grafana alert fired for a persisted open violation, and its booking ID and trace ID matched Loki logs and Tempo spans from booking, payment, and ticketing.
