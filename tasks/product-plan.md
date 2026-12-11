# Sentinel product expansion

- [x] Contract runtime and second integration. Use the SDK to execute the same deadline and evidence checks for ticketing and an order fulfilment example. Verify stale and late evidence.
- [x] Durable jobs and recovery. Commit payment and its obligation together. Retry unknown evidence and resolve expired tickets with an auditable simulated refund. Verify concurrency and retries in RailBench.
- [x] Retention and investigation. Compare full versus selective trace export, generate service graphs before sampling, and keep linked investigation traces for late findings. Verify with live Tempo and Prometheus.
- [x] Adoption and validation. Provide a packaged CLI, independent evidence checks, and a CI workflow. Run Compose and record results with workload limits.

## Remaining experiments

Run the 100,000-transaction workload under a fixed resource budget. Measure SDK latency overhead against a matched baseline with verification disabled. Evaluate optional profiling and a Grafana plugin after external SDK integration feedback.
