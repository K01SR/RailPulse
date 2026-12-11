# Sentinel

Sentinel checks whether a successful request produced the business outcome it promised. The Mumbai Local playground runs actual bookings against three Fastify services and a PostgreSQL ledger. OpenTelemetry, Grafana, Prometheus, Loki, and Tempo show the execution and the business evidence.

## Run locally

With Docker and Compose installed, run:

```sh
docker compose up --build -d
```

Open the [playground](http://localhost:4173) and [Grafana](http://localhost:3030). Compose binds those interfaces to loopback. Grafana opens in viewer mode and includes five provisioned dashboards. Allow a few seconds for the services and telemetry backends to start.

1. Select **Normal operation** and run a booking to establish a baseline.
2. Select **Silent ticket failure**, then run a second booking. The second request returns HTTP 200. The payment ledger shows ₹15 committed and the ticket record is missing.
3. Wait for the 3-second contract deadline and the next reconciliation sweep. Verified fulfilment is 50% across those two paid bookings, with ₹15 unresolved. [Paid bookings remain unfulfilled](http://localhost:3030/alerting/grafana/unfulfilled/view) evaluates every 10 seconds. Keep the breach open until the alert fires if presenting this step.
4. Open the booking or violation trace from the evidence panel. In Grafana, the investigation dashboard accepts the full booking ID. Loki records include that ID and the OpenTelemetry trace ID.
5. Choose **Recover ticket** while the simulated 10-minute travel window is open. The ticket service verifies the existing payment under a database lock and issues one ticket. Expired requests record an escalation instead of issuing a ticket.

Totals are cumulative across persisted bookings. HTTP success uses completed HTTP responses as its denominator. Verified fulfilment uses paid bookings. Affected bookings and unresolved money include paid bookings awaiting their deadline. Grafana separately counts open contract violations after the deadline.

## RailBench

| Scenario | Behavior |
| --- | --- |
| Silent ticket failure | Ticketing acknowledges issuance but skips the ticket insert |
| Lost payment response | Payment commits and closes the HTTP socket before returning |
| Missing webhook | Payment commits and skips confirmation delivery |
| Duplicate webhook | Payment delivers two concurrent signed confirmations |
| Gateway timeout | The simulated gateway returns HTTP 504 before committing |
| OTLP outage | Toxiproxy closes the application exporters' network path to the Collector. Prometheus scraping and ledger reconciliation continue |

```sh
docker compose --profile bench run --rm k6
docker compose --profile bench run --rm k6 run /bench/rush-hour.js
```

The scenario suite checks authoritative outcomes, detection, concurrent recovery and continued reconciliation during the telemetry outage. [Local run results](railbench/reports/local-compose.md). Rush hour defaults to 10 normal bookings per second for 15 seconds. Set `RATE` and `DURATION` through `docker compose run -e` to change the load.

## Reuse the SDK

`packages/sdk` is a dependency-free TypeScript package. Build a local package with `npm ci && npm pack --workspace packages/sdk` and install the resulting tarball in another application.

```ts
import { defineContract } from '@sentinel-lab/sdk';

const contract = defineContract({
  name: 'order-fulfilment',
  trigger: 'payment.confirmed',
  expected: 'order.shipped',
  correlateBy: 'order_id',
  withinMs: 60_000,
});

const result = contract.evaluate({
  key: order.id,
  triggerAt: payment?.committedAt.getTime() ?? null,
  outcome: shipmentStoreAvailable ? (shipment ? 'verified' : 'missing') : 'unknown',
  events: new Set(receivedEventNames),
});
```

An adapter supplies the authoritative trigger timestamp, outcome evidence and observed event names for a correlation key. The SDK evaluates them without depending on Fastify, PostgreSQL, or telemetry. The playground adapter persists evidence and findings in PostgreSQL and performs a one-second reconciliation sweep. A separate violation span links back to the original booking span when its context exists.

Prometheus scrapes booking, payment, ticketing and Collector metrics over a path separate from OTLP. The Collector sends logs to Loki and traces to Tempo. Tempo generates service graph metrics for Prometheus. See the [Loki OTLP ingestion guide](https://grafana.com/docs/loki/latest/send-data/otel/) and [Tempo metrics generator documentation](https://grafana.com/docs/tempo/latest/metrics-from-traces/metrics-generator/).

The simulated payment and ticket services share PostgreSQL. Full trace export keeps the demo easy to investigate. The package can be built locally, and the repository is ready to be pushed to a chosen GitHub remote.

## Development

```sh
npm ci
npm test
npm run build
```

`docker compose down` stops the lab and retains booking records. The PostgreSQL volume is lab data.
