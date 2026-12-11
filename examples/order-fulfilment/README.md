# Order fulfilment example

Run `npm ci && npm run build:sdk && npm run example` from the repository root with Node 22. This example uses the built-in SQLite module. Its invoice, dispatch and check tables use their own schema and import only the public Sentinel SDK. A confirmed invoice with no dispatch fails its contract. A paid invoice with an on-time dispatch passes.

Run `npm run example -- /tmp/sentinel-orders.sqlite` to persist the example's records and findings. The example serializes verification in one process. The railway integration implements concurrent claims, backoff, and atomic result persistence in PostgreSQL.
