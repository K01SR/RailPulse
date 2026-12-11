#!/usr/bin/env bash
set -euo pipefail
# Run from the repository root against a dedicated, idle Compose project.
: "${COMPOSE_PROJECT_NAME:?Set COMPOSE_PROJECT_NAME to a dedicated benchmark project}"
compose=(docker compose)
count=${TRANSACTIONS:-1000}
grafana=${GRAFANA_URL:-http://127.0.0.1:3030}

counters() {
  "${compose[@]}" exec -T booking node --input-type=module -e '
    const metrics = await (await fetch("http://collector:8888/metrics")).text();
    const derived = await (await fetch("http://collector:8889/metrics")).text();
    for (const [name, source, pattern] of [
      ["received", metrics, /^otelcol_processor_tail_sampling_new_trace_id_received_total\{/],
      ["retained", metrics, /^otelcol_processor_tail_sampling_global_count_traces_sampled_total\{.*sampled="true"/],
      ["booking_payment_edges", derived, /^traces_service_graph_request_total\{.*client="booking".*server="payment"/],
    ]) {
      const rows = source.split("\n").filter(line => pattern.test(line));
      console.log(name, rows.reduce((total, line) => total + Number(line.split(" ").at(-1)), 0));
    }'
}

temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
for rate in 100 5; do
  SENTINEL_TRACE_SAMPLE_PERCENT=$rate "${compose[@]}" up -d --no-deps --force-recreate collector
  for attempt in {1..20}; do
    if counters > "$temp/before" 2>/dev/null; then break; fi
    if [ "$attempt" -eq 20 ]; then echo 'Collector did not become ready' >&2; exit 1; fi
    sleep 1
  done
  since=$("${compose[@]}" exec -T postgres psql -U sentinel -Atc 'select clock_timestamp()')
  "${compose[@]}" --profile bench run --rm -e TRANSACTIONS="$count" k6 run /bench/precision.js
  sleep 18
  echo "Healthy trace sampling: $rate%"
  "${compose[@]}" exec -T postgres psql -U sentinel -v "since=$since" < railbench/accuracy.sql
  counters > "$temp/after"
  awk 'NR==FNR{before[$1]=$2;next}{print $1,$2-before[$1]}' "$temp/before" "$temp/after"
  if [ "$count" -le 2000 ]; then
    "${compose[@]}" exec -T postgres psql -U sentinel -At -v "since=$since" > "$temp/traces" <<'SQL'
SELECT v.trace_id FROM violations v JOIN bookings b ON b.id=v.booking_id
WHERE b.booked_at >= :'since'::timestamptz AND b.fault='missing-ticket';
SQL
    node --input-type=module - "$temp/traces" "$grafana" <<'JS'
import { readFile } from 'node:fs/promises';
const ids = (await readFile(process.argv[2], 'utf8')).trim().split(/\s+/).filter(Boolean);
const endpoint = process.argv[3] + '/api/datasources/proxy/uid/tempo/api/traces/';
let retained = 0;
for (let offset = 0; offset < ids.length; offset += 10) {
  const results = await Promise.all(ids.slice(offset, offset + 10).map(async id => {
    const response = await fetch(endpoint + id, {signal: AbortSignal.timeout(5000)});
    if (!response.ok) return false;
    const payload = await response.json();
    return payload.batches?.some(batch => batch.scopeSpans?.some(scope =>
      scope.spans?.some(span => span.name === 'assurance.violation')));
  }));
  retained += results.filter(Boolean).length;
}
console.log(`Investigation spans retained: ${retained}/${ids.length}`);
if (!ids.length || retained !== ids.length) process.exitCode = 1;
JS
  fi
done
