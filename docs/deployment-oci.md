# Deploy Sentinel on Oracle Cloud (OCI)

This guide describes the running OCI deployment, how to reach the private dashboards, how to redeploy a new commit, and how to verify the stack end to end.

## Topology

| Piece | Value |
| --- | --- |
| OCI VM | `ubuntu@161.118.191.37` (`instance-20260819-2250`) |
| SSH key | `~/Documents/Oracle/ssh-key-2026-08-19.key` |
| Release directory | `~/sentinel-oci/releases/<12-char-sha>` |
| Current release pointer | `~/sentinel-oci/current-release` |
| Compose project | `sentinel-oci` |
| Secrets | `~/sentinel-oci/.env` (webhook secret, Grafana admin password) |
| Local tunnel helper | `~/Documents/Oracle/connect-oci-dashboards.sh` |

Only two ports are bound to the VM loopback: the playground (`127.0.0.1:4173`) and Grafana (`127.0.0.1:3030`). Application services, PostgreSQL, Prometheus, Tempo, Loki, and the Collector stay on the Compose network. Nothing is published on the VM's public interface.

```
OCI VM
├── sentinel-oci-booking-1     127.0.0.1:4173  (playground + API)
├── sentinel-oci-grafana-1     127.0.0.1:3030  (dashboards)
├── payment / ticketing / postgres / tempo / loki / prometheus / collector / toxiproxy
└── (no public listeners)
```

## Access the dashboards

### Sentinel playground and Grafana (SSH tunnel)

The tunnel is a **systemd user service**, so it reconnects after network drops and starts at login. Linger is enabled for user `ks`, so it also starts after a reboot.

```bash
systemctl --user status oracle-dashboards.service
~/Documents/Oracle/connect-oci-dashboards.sh
```

| Dashboard | URL |
| --- | --- |
| Sentinel playground | <http://127.0.0.2:4173/> |
| Sentinel Grafana | <http://127.0.0.2:3030/> |
| Oracle Monitor (tunneled) | <http://127.0.0.1:8484/> |

The unit forwards three loopback ports and nothing else:

```
-L 127.0.0.1:8484:127.0.0.1:8484   Oracle Monitor
-L 127.0.0.2:4173:127.0.0.1:4173   Sentinel playground
-L 127.0.0.2:3030:127.0.0.1:3030   Sentinel Grafana
```

Using `127.0.0.2` for Sentinel avoids clashing with a local Compose lab that already owns `127.0.0.1:4173` and `127.0.0.1:3030`.

If the service is not installed, recreate it at `~/.config/systemd/user/oracle-dashboards.service` with the forwards above, then:

```bash
systemctl --user daemon-reload
systemctl --user enable --now oracle-dashboards.service
```

### Oracle Monitor (public HTTPS)

Oracle Monitor is published by the existing Caddy container as:

<https://ks-oracle-monitor.duckdns.org/>

Caddy proxies to `127.0.0.1:8484` only for allowlisted source IPs and returns `403 Forbidden: private control plane` for everyone else. The monitor still requires its own login after the IP check. If your ISP address changes and you see the 403, add the new address to the `@allowed remote_ip` line in `/home/ubuntu/bhudrishti/edge/Caddyfile` and reload Caddy.

Sentinel's playground and Grafana are intentionally **not** public. Grafana is configured for anonymous *Viewer* access, so exposing it would leak booking and payment evidence.

## Redeploy a new commit

Run these from the repository on your machine. The archive contains exactly the committed tree, so uncommitted work is never deployed.

```bash
set -euo pipefail
repo=/home/ks/Projects/RailPulse
host=ubuntu@161.118.191.37
key=$HOME/Documents/Oracle/ssh-key-2026-08-19.key
release=$(git -C "$repo" rev-parse --short=12 HEAD)

git -C "$repo" archive --format=tar.gz HEAD \
  | ssh -i "$key" "$host" "mkdir -p ~/sentinel-oci/releases/$release && tar -xzf - -C ~/sentinel-oci/releases/$release"

ssh -i "$key" "$host" "set -euo pipefail
  cd ~/sentinel-oci/releases/$release
  cp ~/sentinel-oci/.env .env
  docker compose -p sentinel-oci --env-file .env \
    -f compose.yaml -f compose.private.yaml up -d --wait
  printf '%s\n' '$release' > ~/sentinel-oci/current-release"
```

`compose.private.yaml` injects the webhook secret and the Grafana admin password from `.env`, and gives Grafana a named volume so dashboards and users survive a container restart. Keep `.env` on the VM only; it is not part of the release archive.

## Verify the deployment

```bash
ssh -i ~/Documents/Oracle/ssh-key-2026-08-19.key ubuntu@161.118.191.37 \
  'docker ps --filter name=sentinel-oci --format "{{.Names}}\t{{.Status}}"'
```

Through the tunnel:

```bash
curl -s http://127.0.0.2:4173/health
curl -s http://127.0.0.2:4173/api/state | jq '.summary'
curl -s http://127.0.0.2:3030/api/health
```

A healthy playground reports the `ticket-purchase` contract with four probes. The full end-to-end check:

```bash
B=http://127.0.0.2:4173
post() { curl -s -H 'content-type: application/json' -d "$1" "$B/api/bookings"; }

# 1. Baseline: HTTP 200 with a ticket -> verified
post '{"station":"Dadar","fault":"normal"}'

# 2. Silent failure: HTTP 200, paid, no ticket -> violation after the deadline
post '{"station":"Bandra","fault":"missing-ticket"}'
sleep 6
curl -s "$B/api/state" | jq '.summary'   # affected: 1, open_violations: 1

# 3. Recover: one ticket, no extra charge
sid=$(curl -s "$B/api/state" | jq -r '.recent[] | select(.fault=="missing-ticket") | .id' | head -1)
curl -s -X POST "$B/api/bookings/$sid/recover"
curl -s "$B/api/bookings/$sid" | jq '{issued_at, assurance}'
```

Expected after recovery: `issued_at` is set, assurance is `verified`, `open_violations` returns to `0`, and the historical `violations` count stays at `1`.

Observability checks (inside the VM, because Prometheus and Tempo are not published):

```bash
ssh -i ~/Documents/Oracle/ssh-key-2026-08-19.key ubuntu@161.118.191.37 '
  docker exec sentinel-oci-prometheus-1 wget -qO- http://127.0.0.1:9090/api/v1/targets \
    | jq -c "[.data.activeTargets[]|{job:.labels.job,health:.health}]"
  docker exec sentinel-oci-tempo-1 wget -qO- "http://127.0.0.1:3200/api/search?limit=3" \
    | jq -c "{count:(.traces|length),first:(.traces[0]//{}|{rootServiceName,rootTraceName})}"'
```

Every job (`booking`, `payment`, `ticketing`, `collector`, `derived`) should be `up`, and recent traces should include `assurance.violation` after a silent failure.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `Forbidden: private control plane` | Your public IP is not in Caddy's allowlist | Add the current IP to `@allowed remote_ip` in `/home/ubuntu/bhudrishti/edge/Caddyfile`, then `docker exec bhudrishti_caddy caddy reload --config /etc/caddy/Caddyfile` |
| Dashboard unreachable at `127.0.0.2:4173` | Tunnel service stopped | `systemctl --user restart oracle-dashboards.service` |
| `bind: address already in use` | A manual SSH master already holds the forwarded port | `ssh -S ~/.ssh/oracle-monitor.ctl -O exit ubuntu@161.118.191.37`, then restart the unit |
| Playground reachable but API returns 502 | Booking container unhealthy | `docker logs sentinel-oci-booking-1 --tail 100` |
| Grafana shows no data | Datasource or target down | Check the Prometheus target list above; verify all five jobs are `up` |
| Booking stuck without a violation | Monitor loop or clock skew | Check `docker logs sentinel-oci-booking-1` for monitor errors and confirm the VM clock is synced |

## Security notes

- The webhook endpoint is authenticated with `WEBHOOK_SECRET`; the value lives only in `~/sentinel-oci/.env` on the VM.
- Grafana admin credentials come from the same `.env`; anonymous access is read-only.
- Only Oracle Monitor is exposed publicly, and only to allowlisted IPs behind HTTPS.
- The SSH key is the only credential needed from the workstation. Treat it as a production secret.
