# Run and demonstrate Sentinel

## Start and stop

From the repository root, with Docker Engine and the Compose plugin available:

```sh
docker compose up --build -d --wait
docker compose ps
curl -fsS http://127.0.0.1:4173/api/state | jq '{summary, probes, contract}'
```

The [playground](http://localhost:4173) and [Grafana](http://localhost:3030) bind to loopback. Grafana provides anonymous viewer access for the lab. All other services run inside the Compose network. PostgreSQL booking data persists in the project's named volume. `docker compose stop` stops containers while preserving them. `docker compose down` removes this project's containers and network and keeps the named PostgreSQL volume. Avoid `down -v` for runs you want to retain.

To demonstrate exact ratios, use a new Compose project. Stop the regular lab first if it already owns the same ports. Reusing the same demo project name later reuses its stored bookings.

```sh
docker compose stop
docker compose -p sentinel-demo-fresh up --build -d --wait
```

After the demo, use `docker compose -p sentinel-demo-fresh down` and `docker compose up -d --wait` to return to the regular lab.

## Demonstrate the difference

1. In **Guided walkthrough**, choose **Run baseline**. Inspect its payment and ticket in the evidence panel.
2. Choose **Run silent failure**. On a fresh two-booking run the dashboard shows both requests succeeded, one out of two paid bookings was fulfilled, and ₹15 remains unresolved.
3. Keep the breach open while the worker records it and the [Grafana rule](http://localhost:3030/alerting/grafana/unfulfilled/view) evaluates. The contract deadline is three seconds; alert evaluation occurs every ten seconds and can take additional cycles.
4. Use the affected booking UUID in the [investigation dashboard](http://localhost:3030/d/investigation). Compare payment evidence, booking and investigation traces, and Loki logs.
5. Select **Recover ticket**. The evidence panel should show a recovered ticket and the original payment. The resolved booking leaves the unresolved total.

The [presenter run sheet](demo-v0.2.md) includes follow-up options. **Free experiment** exposes all scenarios and the **Run 25 bookings** button. Select a ledger row to see the recovery action or the reason it is unavailable. **Telemetry controls** are separate and require confirmation before interruption. Use [RailBench](railbench.md) for controlled traffic and measured results.

## Fault catalog

The booking input `fault` selects the behavior. Normal operation is the control. The network outage is controlled separately.

| Input | What the lab changes |
| --- | --- |
| `normal` | Capture payment and persist a ticket through the normal service path. |
| `missing-ticket` | Acknowledge issuance without inserting a ticket. |
| `phantom-ticket` | Emit `ticket.issued` without inserting a ticket. |
| `late-ticket` | Delay issuance past the deadline. The original response can time out, and the ticket can arrive afterward. |
| `lost-response` | Commit payment, suppress confirmation, and close the charge response socket. |
| `missing-webhook` | Commit payment and suppress confirmation delivery. |
| `duplicate-webhook` | Send two signed confirmations concurrently. |
| `gateway-timeout` | Simulate a gateway timeout without a captured payment. |
| `out-of-order` | Send a confirmation before capture and deliver another after capture. |
| `outbox-replay` | Skip foreground confirmation and leave a durable outbox job for the worker. |
| `stale-evidence` | Supply a stale first evidence snapshot for an unfulfilled booking. |
| `expired-travel` | End the travel window after two seconds and skip initial issuance. |
| `refund-race` | Skip issuance and allow an explicit refund to compete with ticket recovery. RailBench runs the race. |
| `recovery-disconnect` | Commit a recovered ticket and close the response before acknowledging it. |
| `amount-mismatch` | Capture ₹20 against the expected ₹15 fare so the recovery rules reject issuance. |
| **Interrupt telemetry** | Disable the OTLP path through Toxiproxy. PostgreSQL and direct Prometheus scraping continue. Select **Restore telemetry** afterward. |

## Configuration and defaults

| Setting | Default and when to change it |
| --- | --- |
| `SENTINEL_AUTO_RECOVER` | `0`. Set to `1` when starting or recreating Booking to enable the recovery queue. Leave it off for live investigation. |
| `SENTINEL_TRACE_SAMPLE_PERCENT` | `100`. Set to `5` when recreating Collector for selective retention. |
| `SENTINEL_URL` | `http://127.0.0.1:4173` for the CLI and browser test. |
| `BASE_URL` | k6 defaults to `http://booking:4000` from its container; the host-side restart check defaults to `http://127.0.0.1:4173`. |
| `GRAFANA_URL` | `http://127.0.0.1:3030` for the retention verification script. |
| `VITE_GRAFANA_URL` | Optional build-time frontend override. The default uses the current hostname and port 3030. |
| Service settings | Compose supplies `DATABASE_URL`, `SERVICE`, `OTLP_URL`, and the health-probe addresses. Internal URL overrides are `PAYMENT_URL`, `BOOKING_URL`, and `TICKET_URL`. |

Approval, webhook signing, and viewer defaults are intended for the local lab. Environment or Compose changes need to be present when the relevant service starts. In particular, changing a host port alone does not change the default Grafana links embedded in the playground.

## Troubleshoot by symptom

| Symptom | Check |
| --- | --- |
| Playground or Grafana fails to open | Run `docker compose ps` and check whether the published ports are already owned by another project. |
| HTTP 200 but no ticket | Check the selected fault and the database evidence panel. This is expected for the silent-failure scenarios. |
| Trace unavailable | Give the SDK and Collector time to export and sample. Verify pipeline health and the Grafana range. With selective sampling, try the separate violation trace and the booking ID in Loki. |
| Alert stays normal | Leave the booking unfulfilled after its deadline. Check whether recovery already resolved it, and use the rule's evaluation status. |
| Grafana panel has no data | Confirm the time window and labels, check Prometheus target health, and generate comparable traffic. Ratio panels can lack a value when their denominator is zero. |
| Ledger polling stops | Check the Booking and PostgreSQL logs, then compare the last scan time with the assurance freshness panel. |
| Recovery returns 502 | Read the booking evidence for a committed ticket or refund before retrying the same action. |

```sh
docker compose logs --tail=100 booking payment ticketing
docker compose logs --tail=100 collector tempo loki prometheus grafana
```
