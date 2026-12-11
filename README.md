# Sentinel

Sentinel checks whether a successful request produced the business outcome it promised. The Mumbai Local playground runs actual bookings against three Fastify services and a PostgreSQL ledger. OpenTelemetry, Grafana, Prometheus, Loki, and Tempo show the execution and the business evidence.

[Read the complete documentation](docs/index.md) for architecture, operations, the SDK, benchmarks, and the [Oracle Cloud deployment](docs/deployment-oci.md).

## Run locally

With Docker and Compose installed, run:

```sh
docker compose up --build -d
```

Open the [playground](http://localhost:4173) and [Grafana](http://localhost:3030). Compose binds those interfaces to loopback. Grafana opens in viewer mode and includes five provisioned dashboards. Allow a few seconds for the services and telemetry backends to start.

1. In **Guided walkthrough**, choose **Run baseline** and wait for the issued ticket.
2. Choose **Run silent failure**. The second request returns HTTP 200. The payment ledger shows ₹15 committed and the ticket record is missing.
3. Wait for the 3-second contract deadline and the next reconciliation sweep. Verified fulfilment is 50% across those two paid bookings, with ₹15 unresolved. [Paid bookings remain unfulfilled](http://localhost:3030/alerting/grafana/unfulfilled/view) evaluates every 10 seconds. Keep the breach open until the alert fires if presenting this step.
4. Open the booking or violation trace from the evidence panel. In Grafana, the investigation dashboard accepts the full booking ID. Loki records include that ID and the OpenTelemetry trace ID.
5. Choose **Recover ticket** while the simulated 10-minute travel window is open. The ticket service verifies the existing payment under a database lock and issues one ticket. An expired booking with the correct captured amount receives a simulated refund. A mismatched payment records an escalation.

Use **Free experiment** to choose other faults, stations, channels, or batch traffic. The walkthrough progress is held in the current page, while totals are cumulative across persisted bookings. HTTP success uses completed HTTP responses as its denominator. Verified fulfilment uses paid bookings. Affected bookings and unresolved money include paid bookings awaiting their deadline. Grafana separately counts open contract violations after the deadline.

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

Prometheus scrapes booking, payment, ticketing and Collector metrics over a path separate from OTLP. The Collector sends logs to Loki and traces to Tempo. The Collector generates service graph and span metrics before trace sampling, and Prometheus scrapes them. See the [Loki OTLP ingestion guide](https://grafana.com/docs/loki/latest/send-data/otel/) and [Trace metrics placement guidance](https://grafana.com/docs/tempo/latest/metrics-from-traces/where-to-generate-metrics/).

The simulated payment and ticket services share PostgreSQL. The default keeps every trace for the demo. A selective policy is available for experiments. The package can be built locally, and the repository is ready to be pushed to a chosen GitHub remote.

## Durable assurance and recovery

The payment transaction writes the payment, the deadline job, and the confirmation outbox entry together. The outbox retries missed foreground deliveries. Intentional missing confirmation scenarios suppress delivery so the failure can be demonstrated. A booking API caller can supply an `Idempotency-Key` and reuse the same booking on retry. The PostgreSQL worker records findings from fresh authoritative evidence and treats stale evidence as unknown until the next check. A late ticket still counts as a missed deadline.

Recovering a ticket and refunding a payment share the same database lock and are mutually exclusive. Recovery reuses the captured payment. Set `SENTINEL_AUTO_RECOVER=1 docker compose up -d` to enable a durable recovery queue with a lease and bounded retries. The live demo defaults to manual recovery so there is time to investigate a violation before resolving it.

The [Order fulfilment example](examples/order-fulfilment/README.md) uses the same SDK worker with independent SQLite evidence. [OpenAPI reference](docs/openapi.yaml).

## Selective trace retention

Set `SENTINEL_TRACE_SAMPLE_PERCENT=5 docker compose up -d collector` to keep a 5% sample of healthy traces alongside errors, slow traces, and Sentinel investigation and recovery spans. Restore the demo setting with `SENTINEL_TRACE_SAMPLE_PERCENT=100 docker compose up -d collector`. A delayed violation creates a separately retained trace linked to the original booking context. The original trace may have been discarded. Generate RED metrics and service graphs before sampling so they represent incoming traffic. [Grafana guidance on sampling and metric generation](https://grafana.com/docs/tempo/latest/metrics-from-traces/where-to-generate-metrics/).

Use a dedicated Compose project with no other booking traffic to repeat the comparison. Start it before running the script. With custom Grafana ports set `GRAFANA_URL` as well.

```sh
docker compose -p sentinel-benchmark up --build -d --wait
COMPOSE_PROJECT_NAME=sentinel-benchmark TRANSACTIONS=1000 ./railbench/compare-retention.sh
COMPOSE_PROJECT_NAME=sentinel-benchmark ./railbench/restart-worker.sh
```

The comparison uses one missing ticket for every 20 bookings. PostgreSQL scores actual outcomes independently of the emitted telemetry. The comparison counts trace objects rather than stored bytes. See [comparison results](railbench/reports/product-expansion.md).

## CLI

Run `npm run sentinel -- --help` to list the local CLI commands. It can scaffold and validate a contract, start the lab, inject a booking fault, run RailBench and export the current ledger report. Example commands:

```sh
npm run sentinel -- init
npm run sentinel -- contracts validate
npm run sentinel -- fault inject missing-ticket Dadar
npm run sentinel -- report export sentinel-report.json
```

## Development

```sh
npm ci
npm test
npm run build
```

`docker compose down` stops the lab and retains booking records. The PostgreSQL volume is lab data.

For the browser smoke test, start the lab in manual recovery mode and supply a local Chromium installation:

```sh
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:browser
```
