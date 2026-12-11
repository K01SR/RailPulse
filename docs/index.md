# Sentinel documentation

Sentinel monitors whether a transaction delivered its promised business outcome. In the demo, payment creates an obligation to issue a ticket. Sentinel checks the ticket ledger independently of the HTTP response and the events the services reported.

| Guide | What it covers |
| --- | --- |
| [How Sentinel works](architecture.md) | Components, the life of a booking, and the meaning of a contract violation |
| [Ledger, jobs, and recovery](ledger-and-recovery.md) | Database model, transaction boundaries, retries, and safety guarantees |
| [Run and demonstrate the lab](operations.md) | Startup, configuration, fault catalog, demo, and troubleshooting |
| [Observability and investigation](observability.md) | Grafana dashboards, Prometheus metrics, logs, traces, alerts, and sampling |
| [Use and extend the SDK](sdk-and-development.md) | SDK API, adapters, HTTP API, CLI, development, and contributions |
| [RailBench and benchmark methodology](railbench.md) | Test commands, independent scoring, measured results, and limits |
| [Deploy on Oracle Cloud](deployment-oci.md) | OCI topology, private dashboard access, redeploys, verification, and troubleshooting |
| [Live demo run sheet](demo-v0.2.md) | What to show an audience in a few minutes |
| [HTTP API specification](openapi.yaml) | Machine-readable OpenAPI description |
| [Local Git workflow](git-workflow.md) | Branching, tagging, and publishing |
| [Architecture decisions](decisions/README.md) | Why the current design uses durable SQL jobs, separate evidence, and tail sampling |

For a first run, start the Compose lab with `docker compose up --build -d --wait`, then open the [playground](http://localhost:4173) and [Grafana](http://localhost:3030).
