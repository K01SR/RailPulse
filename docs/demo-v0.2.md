# Sentinel v0.2 demo

Run `docker compose up --build -d --wait` and open the [playground](http://localhost:4173), the [executive dashboard](http://localhost:3030/d/executive), and the [paid-booking alert](http://localhost:3030/alerting/grafana/unfulfilled/view).

For the opening demonstration, open **Guided walkthrough**, run the baseline, and then run the silent failure on a fresh Compose database. The playground shows HTTP 200 for both, 50% verified fulfilment, and ₹15 unresolved. After the alert fires, follow the trace to the booking, payment, and ticketing services. Use the booking ID in the investigation dashboard to find the matching logs. Recover the ticket and verify that the payment record remains the same. Keep auto-recovery disabled for this walkthrough.

Open **Free experiment** for a follow-up based on the audience:

| Show | What to point out |
| --- | --- |
| Ticket event without a record | The event claims issuance. The database shows the ticket is missing, so the contract still fails. |
| Expired travel window | The recovery decision refunds the captured payment. It issues no ticket. |
| Recovery response lost | The first recovery loses the connection after the ticket commits. The next lookup or retry finds one issued ticket and one original payment. |
| Interrupt telemetry | Trace delivery is interrupted while the durable worker still verifies booking records. Restore telemetry after this check. |
| RailBench retention report | At 5% healthy sampling, the measured comparison retains all investigation traces and preserves the full pre-sampling dependency count. |

Show the [SQLite order fulfilment example](../examples/order-fulfilment/README.md) if asked how another developer would adopt the SDK. It uses the same contract runtime with a different schema and evidence adapter. The [OpenAPI file](openapi.yaml) describes the local lab endpoints.
