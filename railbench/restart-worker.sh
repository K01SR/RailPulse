#!/usr/bin/env bash
set -euo pipefail
base=${BASE_URL:-http://127.0.0.1:4173}
booking=$(curl -fsS -H 'Content-Type: application/json' -d '{"station":"Thane","fault":"missing-ticket"}' "$base/api/bookings" | jq -er .id)
trap 'docker compose start booking >/dev/null' EXIT
docker compose kill -s KILL booking
# The deadline expires while the process is down, so only persisted work can detect it.
sleep 4
docker compose start booking
for ((attempt=0; attempt<30; attempt++)); do
  json=$(curl -fsS "$base/api/bookings/$booking" 2>/dev/null || true)
  if jq -e '.detected_at and (.job_state=="violated")' <<<"$json" >/dev/null; then
    curl -fsS -X POST "$base/api/bookings/$booking/recover" | jq -e '.outcome=="issued" or .outcome=="already-issued"'
    trap - EXIT
    exit 0
  fi
  sleep 1
done
echo "Persisted obligation did not resume after worker restart" >&2
exit 1
