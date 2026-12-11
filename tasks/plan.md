# Sentinel proof of concept

Three Fastify services share one PostgreSQL instance with distinct authoritative payment and ticket records. A booking-side reconciler applies a transport-independent SDK to persisted evidence. It can detect obligations even when the confirmation never reaches the booking service. The playground queries the real ledger and Grafana consumes independent metrics and OTLP signals.

Checkout is scoped to a synthetic booking. Recovery uses a separate ticket endpoint within the booking's travel window and has no charging code. The six fault scenarios are missing ticket, lost payment response, missing webhook, duplicate webhook, gateway timeout, and OTLP network outage.

Verify durable outcomes first, then bring up the Compose stack and check the browser, Grafana data sources, alert rules, and RailBench.
