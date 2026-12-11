import './telemetry.js';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { SpanKind, trace, SpanStatusCode } from '@opentelemetry/api';
import { assessment, contract, event, evidence, pool, recentEvidence, totals } from './db.js';
import { requestResolution } from './recovery.js';
import { span, service, report, shutdownTelemetry } from './telemetry.js';
import { book, charge, confirm, authentic, issue, retryConfirmations } from './operations.js';
import { startMonitor, setTelemetry, registry, probes, lastScan, requests, latency, active } from './monitor.js';

const app = Fastify({ logger: true });
const idSchema = z.uuid();
const idBody = z.object({ id: idSchema });
const faults = z.enum(['normal','missing-ticket','lost-response','missing-webhook','duplicate-webhook','gateway-timeout','out-of-order','stale-evidence','expired-travel','refund-race','recovery-disconnect','amount-mismatch','phantom-ticket','late-ticket','outbox-replay']);
const stations = z.enum(['Churchgate','Dadar','Bandra','Andheri','Borivali','Thane','Kurla']);
const bookingSchema = z.object({ station: stations, fault: faults, channel: z.enum(['app','kiosk']).default('app') });
const view = (row: NonNullable<Awaited<ReturnType<typeof evidence>>>) => ({ ...row, assurance: assessment(row) });

app.addHook('onRequest', async () => { active.inc(); });
app.addHook('onResponse', async (request, reply) => {
  active.dec();
  if (!request.routeOptions.url || request.routeOptions.url === '/metrics') return;
  const labels = { route: request.routeOptions.url, status: String(reply.statusCode) };
  requests.inc(labels);
  latency.observe(labels, reply.elapsedTime / 1000);
});
app.get('/health', async () => {
  await pool.query('SELECT 1');
  return { service };
});
app.get('/metrics', async (_, reply) => reply.type(registry.contentType).send(await registry.metrics()));

let timer: ReturnType<typeof setInterval> | undefined;
if (service === 'booking') {
  timer = await startMonitor(error => app.log.error(error));
  app.post('/api/bookings', async (request, reply) => {
    const input = bookingSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'Choose a supported station and fault' });
    const key = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/).optional().safeParse(request.headers['idempotency-key']);
    if (!key.success) return reply.code(400).send({ error: 'Invalid Idempotency-Key' });
    const result = await span('POST /api/bookings', { ...input.data }, async () => {
      const outcome = await book(input.data.station, input.data.fault, input.data.channel, key.data);
      trace.getActiveSpan()?.setAttribute('http.response.status_code', outcome.status);
      if (outcome.status >= 500) trace.getActiveSpan()?.setStatus({ code: SpanStatusCode.ERROR });
      return outcome;
    }, { kind: SpanKind.SERVER, headers: request.headers });
    if (!result.id) return reply.code(409).send({ error: 'Idempotency-Key already belongs to a different booking' });
    return reply.code(result.status).send({ id: result.id, httpStatus: result.status });
  });
  app.post('/internal/webhook', async (request, reply) => {
    const body = idBody.extend({ signature: z.string() }).safeParse(request.body);
    if (!body.success || !authentic(body.data.id, body.data.signature)) return reply.code(401).send();
    const { id } = body.data;
    const applied = await span('payment.webhook', { 'booking.id': id }, () => confirm(id),
      { kind: SpanKind.SERVER, headers: request.headers });
    return reply.code(applied ? 204 : 409).send();
  });
  app.get('/api/state', async () => {
    const [summary, recent] = await Promise.all([totals(), recentEvidence()]);
    return { summary, recent: recent.map(view), probes, lastScan, contract: contract.rule };
  });
  app.get('/api/bookings/:id', async (request, reply) => {
    const params = idBody.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'Invalid booking ID' });
    const row = await evidence(params.data.id);
    return row ? view(row) : reply.code(404).send({ error: 'Booking not found' });
  });
  app.post('/api/bookings/:id/:action', async (request, reply) => {
    const params = idBody.extend({ action: z.enum(['recover','refund']) }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'Invalid booking ID or action' });
    const { id, action } = params.data;
    const record = await evidence(id);
    if (!record) return reply.code(404).send({ error: 'Booking not found' });
    if (!record.issued_at && !record.detected_at) {
      return reply.code(409).send({ outcome: 'not-eligible' });
    }
    const outcome = await requestResolution(id, action);
    return reply.code(outcome.status).send({ outcome: outcome.outcome });
  });
  app.put('/api/telemetry', async (request, reply) => {
    const body = z.object({ enabled: z.boolean() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Choose enabled or disabled' });
    await setTelemetry(body.data.enabled);
    return { enabled: body.data.enabled };
  });
  if (process.env.SERVE_UI === '1') {
    await app.register(fastifyStatic, { root: fileURLToPath(new URL('../apps/playground/dist', import.meta.url)) });
  }
}

if (service === 'payment') {
  let dispatching = false;
  timer = setInterval(async () => {
    if (dispatching) return;
    dispatching = true;
    try { await retryConfirmations(); }
    catch (error) { app.log.error(error); }
    finally { dispatching = false; }
  }, 1000);
  app.post('/internal/charge', async (request, reply) => {
    const body = idBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send();
    const { id } = body.data;
    const outcome = await span('payment.charge', { 'booking.id': id },
      () => charge(id), { kind: SpanKind.SERVER, headers: request.headers });
    if (outcome === 'disconnect') {
      active.dec();
      const labels = { route: '/internal/charge', status: 'disconnect' };
      requests.inc(labels);
      latency.observe(labels, reply.elapsedTime / 1000);
      reply.hijack();
      reply.raw.destroy();
      return;
    }
    return reply.code(outcome === 'timeout' ? 504 : outcome === 'not-found' ? 404 : 200).send({ outcome });
  });
}
if (service === 'ticketing') {
  app.post('/internal/issue', async (request, reply) => {
    const body = idBody.extend({ recovery: z.boolean(), refund: z.boolean().optional() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send();
    const { id, recovery, refund } = body.data;
    const outcome = await span('ticket.issue', { 'booking.id': id, recovery }, async () => {
      const record = await evidence(id);
      if (!recovery && record?.fault === 'late-ticket') {
        await new Promise(resolve => setTimeout(resolve, 3500));
      }
      if (!recovery && record?.fault === 'phantom-ticket') {
        await event(pool, id, 'ticket.issued');
        report('ticket.issued', id);
        return 'acknowledged';
      }
      if (!recovery && record && ['missing-ticket','expired-travel','refund-race','recovery-disconnect','stale-evidence'].includes(record.fault)) {
        await event(pool, id, 'ticket.acknowledged');
        report('ticket.acknowledged', id);
        return 'acknowledged';
      }
      const result = await issue(id, recovery, refund);
      if (recovery && result === 'issued' && record?.fault === 'recovery-disconnect') return 'disconnect';
      return result;
    }, { kind: SpanKind.SERVER, headers: request.headers });
    if (outcome === 'disconnect') {
      active.dec();
      reply.hijack();
      reply.raw.destroy();
      return;
    }
    const rejected = ['payment-unverified','travel-window-expired','not-eligible'].includes(outcome);
    return reply.code(rejected ? 409 : 200).send({ outcome });
  });
}

app.addHook('onClose', async () => {
  if (timer) clearInterval(timer);
  await pool.end();
  await shutdownTelemetry();
});
process.once('SIGTERM', () => void app.close());
await app.listen({ port: Number(process.env.PORT ?? 4000), host: '0.0.0.0' });
