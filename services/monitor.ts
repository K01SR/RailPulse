import { readFile } from 'node:fs/promises';
import { Counter, Gauge, Histogram, Registry } from 'prom-client';
import { pool, totals } from './db.js';
import { autoRecover, runRecoveryJobs } from './recovery.js';
import { backfillJobs, bookingWorker } from './assurance.js';

export const registry = new Registry<typeof Registry.OPENMETRICS_CONTENT_TYPE>();
registry.setContentType(Registry.OPENMETRICS_CONTENT_TYPE);
const requestLabels = ['route', 'status'] as const;
export const requests = new Counter({
  name: 'sentinel_http_requests_total', help: 'Completed HTTP requests', labelNames: requestLabels, registers: [registry],
});
export const latency = new Histogram({
  name: 'sentinel_http_duration_seconds', help: 'Request duration', labelNames: requestLabels, registers: [registry],
});
export const active = new Gauge({
  name: 'sentinel_active_requests', help: 'In-flight HTTP requests', registers: [registry],
});
const violationCounter = new Counter({
  name: 'sentinel_detected_total', help: 'Newly detected violations with trace exemplars',
  enableExemplars: true, registers: [registry],
});
const pipeline = new Gauge({
  name: 'sentinel_pipeline_up', help: 'Independent pipeline component probe',
  labelNames: ['component'], registers: [registry],
});
const lastCheck = new Gauge({
  name: 'sentinel_reconciliation_timestamp_seconds', help: 'Last successful database reconciliation',
  registers: [registry],
});
const business = new Gauge({
  name: 'sentinel_ledger', help: 'Business outcomes from PostgreSQL', labelNames: ['measure'], registers: [registry],
});
const impact = new Gauge({
  name: 'sentinel_station_affected', help: 'Paid bookings missing a ticket by origin station', labelNames: ['station', 'line', 'channel'],
  registers: [registry],
});
const contractResults = new Counter({
  name: 'sentinel_contract_results_total', help: 'Durable completed contract checks',
  labelNames: ['outcome'], registers: [registry],
});
const publishedResults = { verified: 0, violated: 0 };
const scenarios = new Gauge({
  name: 'sentinel_scenario_bookings', help: 'Bookings grouped by injected fault and HTTP status',
  labelNames: ['fault', 'http_status'], registers: [registry],
});

export let probes: Record<string, boolean> = {};
export let lastScan: number | null = null;
const proxy = process.env.TOXIPROXY_URL;

export async function setTelemetry(enabled: boolean) {
  if (!proxy) throw new Error('Toxiproxy is not configured');
  const response = await fetch(proxy + '/proxies/otlp', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled }), signal: AbortSignal.timeout(1500),
  });
  if (!response.ok) throw new Error('Could not change telemetry proxy');
  await response.body?.cancel();
}

async function probe() {
  const urls: Record<string, string | undefined> = {
    collector: process.env.COLLECTOR_HEALTH,
    loki: process.env.LOKI_HEALTH,
    tempo: process.env.TEMPO_HEALTH,
    exporter_path: proxy && proxy + '/proxies/otlp',
  };
  probes = Object.fromEntries(await Promise.all(Object.entries(urls).filter(([, url]) => url).map(async ([name, url]) => {
    let up = false;
    try {
      const response = await fetch(url!, { signal: AbortSignal.timeout(1000) });
      up = response.ok && (name !== 'exporter_path' || (await response.json()).enabled === true);
      if (!response.bodyUsed) await response.body?.cancel();
    } catch { /* An unreachable component is reported downstream. */ }
    pipeline.set({ component: name }, Number(up));
    return [name, up] as const;
  })));
}

const worker = bookingWorker(id => {
  violationCounter.inc({ labels: {}, value: 1, exemplarLabels: id ? { trace_id: id } : {} });
});

async function reconcile() {
  for (let batch = 0; batch < 10; batch++) {
    if (await worker.runOnce() < 100) break;
  }
  const [summary, stations, counts] = await Promise.all([
    totals(),
    pool.query(`SELECT b.station, b.channel, CASE WHEN b.station IN ('Thane','Kurla') THEN 'Central' ELSE 'Western' END AS line,
      count(*)::int AS count FROM bookings b JOIN payments p ON b.id=p.booking_id
      LEFT JOIN tickets t ON b.id=t.booking_id LEFT JOIN refunds r ON b.id=r.booking_id
      WHERE t.booking_id IS NULL AND r.booking_id IS NULL GROUP BY b.station,b.channel`),
    pool.query(`SELECT fault,http_status,count(*)::int AS count FROM bookings
      WHERE http_status IS NOT NULL GROUP BY fault,http_status`),
  ]);
  for (const [measure, value] of Object.entries(summary)) business.set({ measure }, value);
  const results = { verified: summary.verified_contracts, violated: summary.breached_contracts };
  for (const outcome of ['verified', 'violated'] as const) {
    contractResults.inc({ outcome }, Math.max(0, results[outcome] - publishedResults[outcome]));
    publishedResults[outcome] = results[outcome];
  }
  impact.reset();
  for (const row of stations.rows) impact.set({ station: row.station, line: row.line, channel: row.channel }, row.count);
  for (const row of counts.rows) scenarios.set({ fault: row.fault, http_status: row.http_status }, row.count);
  lastScan = Date.now();
  lastCheck.set(lastScan / 1000);
}

export async function startMonitor(onError: (error: unknown) => void) {
  await pool.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
  await backfillJobs();
  if (proxy) {
    const response = await fetch(proxy + '/proxies/otlp', { signal: AbortSignal.timeout(2000) });
    const exists = response.ok;
    await response.body?.cancel();
    if (!exists) {
      const created = await fetch(proxy + '/proxies', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'otlp', listen: '0.0.0.0:4318', upstream: 'collector:4318' }),
        signal: AbortSignal.timeout(2000),
      });
      if (!created.ok) throw new Error('Could not create OTLP proxy');
      await created.body?.cancel();
    }
  }
  let recoveryBusy = false;
  const runRecovery = async () => {
    if (!autoRecover || recoveryBusy) return;
    recoveryBusy = true;
    try { await runRecoveryJobs(); }
    catch (error) { onError(error); }
    finally { recoveryBusy = false; }
  };
  let busy = false;
  const scan = async () => {
    if (busy) return;
    busy = true;
    try { await Promise.all([reconcile(), probe()]); }
    catch (error) { onError(error); }
    finally { busy = false; }
  };
  await scan();
  return setInterval(() => { void scan(); void runRecovery(); }, 1000);
}
