import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = { vus: 1, iterations: 1, thresholds: { checks: ['rate==1'] } };
const base = __ENV.BASE_URL || 'http://booking:4000';
const headers = { 'Content-Type': 'application/json' };

function book(fault, status) {
  const response = http.post(base + '/api/bookings', JSON.stringify({ station: 'Dadar', fault }), { headers });
  check(response, { [fault + ' returns expected HTTP status']: r => r.status === status });
  return response.json('id');
}

function evidence(id) { return http.get(base + '/api/bookings/' + id).json(); }

function waitFor(read, predicate) {
  for (let attempt = 0; attempt < 24; attempt++) {
    const value = read();
    if (predicate(value)) return value;
    sleep(0.25);
  }
  return read();
}

function assertRecovery(id) {
  const record = waitFor(() => evidence(id), r => Boolean(r.detected_at));
  check(record, {
    'paid booking without a ticket triggers a persisted violation': r =>
      r.paid_at && !r.issued_at && r.detected_at && r.assurance.status === 'violated',
  });
  const path = base + '/api/bookings/' + id + '/recover';
  const outcomes = http.batch([['POST', path], ['POST', path]]).map(r => r.json('outcome')).sort();
  check(outcomes.join(','), { 'concurrent recovery issues exactly once': value => value === 'already-issued,issued' });
  const repaired = evidence(id);
  check(repaired, {
    'original payment is preserved and one ticket exists': r => r.paid_at === record.paid_at && r.recovered &&
      r.names.filter(name => name === 'payment.committed').length === 1 &&
      r.names.filter(name => name === 'ticket.issued').length === 1,
  });
}

export default function () {
  check(evidence(book('normal', 200)), {
    'normal booking is fulfilled': r => r.assurance.status === 'verified',
  });
  assertRecovery(book('missing-ticket', 200));
  assertRecovery(book('lost-response', 502));
  const missing = book('missing-webhook', 200);
  check(evidence(missing), {
    'persisted payment exists without incoming confirmation': r =>
      r.paid_at && r.assurance.missingEvents.includes('payment.confirmed'),
  });
  assertRecovery(missing);
  check(evidence(book('duplicate-webhook', 200)), {
    'duplicate delivery produces one charge and one ticket': r =>
      r.names.filter(name => name === 'payment.confirmed').length === 2 &&
      r.names.filter(name => name === 'payment.committed').length === 1 &&
      r.names.filter(name => name === 'ticket.issued').length === 1,
  });
  check(evidence(book('gateway-timeout', 504)), {
    'gateway timeout leaves no charge or ticket': r => !r.paid_at && !r.issued_at,
  });
  const pipeline = base + '/api/telemetry';
  const state = () => http.get(base + '/api/state').json();
  try {
    http.put(pipeline, '{"enabled":false}', { headers });
    const degraded = waitFor(state, r => r.probes.exporter_path === false);
    check(degraded, { 'independent probe detects broken OTLP path': r => r.probes.exporter_path === false });
    assertRecovery(book('missing-ticket', 200));
  } finally {
    http.put(pipeline, '{"enabled":true}', { headers });
    const restored = waitFor(state, r => r.probes.exporter_path === true);
    check(restored, { 'OTLP path recovers': r => r.probes.exporter_path === true });
  }
}
