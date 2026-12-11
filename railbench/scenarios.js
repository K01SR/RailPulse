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
  const key = 'railbench-' + Date.now() + '-' + Math.random();
  const bookingUrl = base + '/api/bookings';
  const normalBody = JSON.stringify({ station: 'Dadar', fault: 'normal' });
  const keyed = { headers: { ...headers, 'Idempotency-Key': key } };
  const replays = http.batch([['POST', bookingUrl, normalBody, keyed], ['POST', bookingUrl, normalBody, keyed]]);
  check(replays, { 'concurrent checkout retry reuses one booking': r => r[0].json('id') === r[1].json('id') &&
    [200,202].includes(r[0].status) && [200,202].includes(r[1].status) });
  check(http.post(bookingUrl, JSON.stringify({ station: 'Thane', fault: 'normal' }), keyed), {
    'a checkout key cannot be reused for different booking inputs': r => r.status === 409,
  });
  const replay = book('outbox-replay', 200);
  check(waitFor(() => evidence(replay), r => Boolean(r.issued_at)), {
    'durable outbox publishes a missed foreground confirmation': r => r.issued_at &&
      r.names.filter(name => name === 'payment.committed').length === 1,
  });

  const outOfOrder = evidence(book('out-of-order', 200));
  check(outOfOrder, {
    'early confirmation is deferred until durable payment exists': r =>
      r.names.indexOf('payment.confirmation_deferred') >= 0 &&
      r.names.indexOf('payment.confirmation_deferred') < r.names.indexOf('payment.committed') &&
      r.assurance.status === 'verified',
  });

  const stale = book('stale-evidence', 200);
  check(waitFor(() => evidence(stale), r => r.job_state === 'unknown'), {
    'stale evidence becomes unknown without raising a violation': r => r.job_state === 'unknown' && !r.detected_at,
  });
  assertRecovery(stale);

  const expired = book('expired-travel', 200);
  waitFor(() => evidence(expired), r => Boolean(r.detected_at));
  const expiredPath = base + '/api/bookings/' + expired + '/recover';
  check(http.post(expiredPath), { 'expired recovery refunds instead of issuing': r => r.json('outcome') === 'refunded' });
  check(http.post(expiredPath), { 'retry acknowledges existing refund': r => r.json('outcome') === 'already-refunded' });
  check(evidence(expired), { 'expired booking has exactly one refund and no ticket': r => r.refunded_at && !r.issued_at &&
      r.names.filter(name => name === 'payment.refunded').length === 1 });

  const race = book('refund-race', 200);
  waitFor(() => evidence(race), r => Boolean(r.detected_at));
  http.batch([['POST', base + '/api/bookings/' + race + '/refund'], ['POST', base + '/api/bookings/' + race + '/recover']]);
  check(evidence(race), { 'concurrent refund and issuance are mutually exclusive': r =>
    Number(Boolean(r.issued_at)) + Number(Boolean(r.refunded_at)) === 1 });

  const disconnected = book('recovery-disconnect', 200);
  waitFor(() => evidence(disconnected), r => Boolean(r.detected_at));
  const recoveryPath = base + '/api/bookings/' + disconnected + '/recover';
  check(http.post(recoveryPath), { 'recovery connection closes after commit': r => r.status === 502 });
  check(http.post(recoveryPath), { 'retry discovers the committed ticket': r => r.json('outcome') === 'already-issued' });
  check(evidence(disconnected), { 'connection loss does not duplicate financial or ticket effects': r =>
    r.names.filter(name => name === 'payment.committed').length === 1 &&
    r.names.filter(name => name === 'ticket.issued').length === 1 });

  const phantom = book('phantom-ticket', 200);
  const phantomFinding = waitFor(() => evidence(phantom), r => Boolean(r.detected_at));
  check(phantomFinding, { 'a ticket-issued event cannot substitute for a ticket record': r =>
    r.detected_at && !r.issued_at && r.names.includes('ticket.issued') && r.assurance.missingEvents.length === 0 });
  check(http.post(base + '/api/bookings/' + phantom + '/recover'), {
    'phantom ticket can be recovered from the payment': r => r.json('outcome') === 'issued',
  });

  const mismatch = book('amount-mismatch', 502);
  waitFor(() => evidence(mismatch), r => Boolean(r.detected_at));
  check(evidence(mismatch), { 'captured fare differs from booking fare and no ticket exists': r =>
    r.paid_amount_paise === 2000 && r.amount_paise === 1500 && !r.issued_at });
  check(http.post(base + '/api/bookings/' + mismatch + '/recover'), {
    'mismatched fare cannot be recovered as a ticket': r => r.status === 409 && r.json('outcome') === 'payment-unverified',
  });

  const late = book('late-ticket', 502);
  check(waitFor(() => evidence(late), r => Boolean(r.issued_at && r.detected_at)), {
    'late fulfilment is recorded as a breach even after the ticket arrives': r =>
      r.issued_at && r.detected_at && r.assurance.status === 'verified' && r.job_state === 'violated',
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
