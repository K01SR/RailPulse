import { readFile } from 'node:fs/promises';
import { Counter, Gauge, Histogram, Registry } from 'prom-client';
import { pool, contract, assessment, totals, evidence, transaction } from './db.js';
import { report, span, traceId } from './telemetry.js';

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
  name: 'sentinel_station_affected', help: 'Paid bookings missing a ticket by origin station', labelNames: ['station'],
  registers: [registry],
});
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

async function reconcile() {
  const { rows } = await pool.query(`
    SELECT b.id, b.trace_id, b.span_id FROM bookings b JOIN payments p ON b.id=p.booking_id
    LEFT JOIN tickets t ON b.id=t.booking_id LEFT JOIN violations v ON b.id=v.booking_id
    WHERE t.booking_id IS NULL AND v.booking_id IS NULL
    AND p.paid_at <= now()-$1::int*interval '1 millisecond' ORDER BY p.paid_at LIMIT 100
  `, [contract.rule.withinMs]);
  await Promise.all(rows.map(async row => {
    const links = /^[a-f0-9]{32}$/.test(row.trace_id) && /^[a-f0-9]{16}$/.test(row.span_id)
      ? [{ context: { traceId: row.trace_id, spanId: row.span_id, traceFlags: 1 } }] : [];
    await span('assurance.violation', { 'booking.id': row.id, 'sentinel.priority': 'critical' }, async () => {
      const record = await transaction(async client => {
        await client.query('SELECT id FROM bookings WHERE id=$1 FOR UPDATE', [row.id]);
        const current = await evidence(row.id, client);
        if (!current || current.detected_at || assessment(current).status !== 'violated') return;
        await client.query('INSERT INTO violations (booking_id,trace_id) VALUES ($1,$2)', [row.id, traceId()]);
        return current;
      });
      if (!record) return;
      report('assurance.violation', row.id, { station: record.station, fault: record.fault });
      const id = traceId();
      violationCounter.inc({ labels: {}, value: 1, exemplarLabels: id ? { trace_id: id } : {} });
    }, { links });
  }));
  const [summary, stations, counts] = await Promise.all([
    totals(),
    pool.query(`SELECT b.station,count(*)::int AS count FROM bookings b JOIN payments p ON b.id=p.booking_id
      LEFT JOIN tickets t ON b.id=t.booking_id WHERE t.booking_id IS NULL GROUP BY b.station`),
    pool.query(`SELECT fault,http_status,count(*)::int AS count FROM bookings
      WHERE http_status IS NOT NULL GROUP BY fault,http_status`),
  ]);
  for (const [measure, value] of Object.entries(summary)) business.set({ measure }, value);
  impact.reset();
  for (const row of stations.rows) impact.set({ station: row.station }, row.count);
  for (const row of counts.rows) scenarios.set({ fault: row.fault, http_status: row.http_status }, row.count);
  lastScan = Date.now();
  lastCheck.set(lastScan / 1000);
}

export async function startMonitor(onError: (error: unknown) => void) {
  await pool.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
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
  let busy = false;
  const scan = async () => {
    if (busy) return;
    busy = true;
    try { await Promise.all([reconcile(), probe()]); }
    catch (error) { onError(error); }
    finally { busy = false; }
  };
  await scan();
  return setInterval(() => void scan(), 1000);
}
