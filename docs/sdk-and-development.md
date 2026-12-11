# Use and extend the SDK

`@sentinel-lab/sdk` is a dependency-free TypeScript package. It evaluates business contracts. Your application supplies the storage, schedule, evidence reader, and handling for findings.

## Define and evaluate a contract

```ts
import { defineContract } from '@sentinel-lab/sdk';

const shipment = defineContract({
  name: 'order-fulfilment',
  trigger: 'invoice.paid',
  expected: 'parcel.dispatched',
  correlateBy: 'order_id',
  withinMs: 30_000,
});

const finding = shipment.evaluate({
  key: 'order-42',
  triggerAt: 10_000,
  outcome: 'missing',
  events: new Set(['invoice.paid']),
}, 40_000);

console.log(finding);
// key: order-42, status: violated, deadline: 40000, missingEvents: [parcel.dispatched]
```

Use epoch milliseconds for real timestamps. `withinMs` must be positive and finite. `correlateBy` documents the join key; it does not extract that key from an incoming event. The adapter supplies `key` and associates reported event names with it. `triggerAt: null` means the authoritative trigger is absent. A missing expected event can flag a discrepancy even if the authoritative record exists.

The immediate evaluator knows whether an outcome is currently present. If the SLA depends on when it occurred, use the worker and supply `outcomeAt`.

## Run a recurring worker

`createWorker(adapter, { maxAgeMs, now })` returns `runOnce()`. The optional clock makes timing testable. An adapter implements `runDue(handle)`:

1. Claim due jobs. Each job provides the definition, correlation key, and authoritative `triggeredAt`.
2. Call `handle(job, readEvidence)`. The reader supplies `observedAt`, `outcome`, optionally `outcomeAt`, and event names. A failed read or a stale snapshot produces an unknown finding for a triggered job.
3. Save the result. Reschedule unknown and pending jobs. Finalize verified or violated jobs and persist the effect once. Return the number of jobs processed or selected, following a consistent batching policy.

The adapter owns leases, transaction boundaries, telemetry export, and recovery. Tie the original business write to the job so a crash cannot lose the obligation. Compare the [SQLite order example](../examples/order-fulfilment/README.md) with the [railway PostgreSQL adapter](../services/assurance.ts).

```sh
npm ci
npm run build:sdk
npm run example
npm pack --workspace packages/sdk
```

In another project, install with `npm install /path/to/sentinel-lab-sdk-0.2.0.tgz`.

## HTTP API

Start the lab before using these examples. The first request creates a simulated transaction and returns its booking ID. See [OpenAPI](openapi.yaml) for parameters and responses.

```sh
base=http://127.0.0.1:4173
id=$(curl -fsS "$base/api/bookings" \
  -H 'Content-Type: application/json' \
  -d '{"station":"Dadar","channel":"app","fault":"missing-ticket"}' | jq -er .id)

curl -fsS "$base/api/bookings/$id" |
  jq '{id,http_status,paid_at,paid_amount_paise,issued_at,job_state,assurance,detected_at,names}'
```

Wait for `detected_at` before recovering a missing ticket.

```sh
curl -fsS -X POST "$base/api/bookings/$id/recover"
curl -fsS "$base/api/state" | jq '.summary'
```

A booking result includes its UUID even for selected injected HTTP errors. Use an optional `Idempotency-Key` only when repeating the same logical request. The state endpoint returns evidence for up to 25 recent bookings. Use the per-booking endpoint for an older booking.

## CLI

The workspace command is `npm run sentinel -- <command>`. To distribute the CLI separately, use `npm pack --workspace packages/cli`. Docker commands expect the working directory to be the Compose repository. API commands accept `SENTINEL_URL`.

| Arguments | Behavior |
| --- | --- |
| `init [file]` | Create a sample JSON contract. Defaults to `contract.json`. |
| `contracts validate [file]` | Validate required contract fields and a positive integer deadline. |
| `demo start` | Build and start Compose and wait for service readiness. |
| `fault inject <scenario> [station]` | Send a booking request with a selected fault. Defaults to Dadar. |
| `benchmark run` | Run the default k6 fault suite. |
| `report export [file]` | Export live state as JSON. Defaults to `report.json`. |

Scaffolding and report export refuse to overwrite an existing file. Contract validation checks a file without activating it in the railway service. The live railway contract is wired in [`services/db.ts`](../services/db.ts).

## Develop and verify

```sh
npm ci
npm test
npm run build
npm run example
docker compose up --build -d --wait
docker compose --profile bench run --rm k6
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:browser
```

Use Node 22, the npm lockfile, and the documented Compose ports. `npm run dev` starts the playground's Vite development server only. Use the Compose-served app for the full booking workflow. The browser smoke test expects manual recovery. The [verification workflow](../.github/workflows/verify.yml) also runs the worker restart check.

When changing a contract or API, update the SDK tests, RailBench scenario, [OpenAPI](openapi.yaml), and affected dashboard queries or documentation. See the [local Git guide](git-workflow.md).
