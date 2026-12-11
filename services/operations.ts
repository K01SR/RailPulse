import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { event, evidence, pool, transaction } from './db.js';
import { post, report, spanId, traceId } from './telemetry.js';

export const paymentUrl = process.env.PAYMENT_URL ?? 'http://payment:4000';
export const ticketUrl = process.env.TICKET_URL ?? 'http://ticketing:4000';
const secret = process.env.WEBHOOK_SECRET ?? 'sentinel-local-sandbox';
const sign = (id: string) => createHmac('sha256', secret).update(id).digest('hex');
export const authentic = (id: string, signature: string) =>
  /^[a-f0-9]{64}$/.test(signature) && timingSafeEqual(Buffer.from(signature), Buffer.from(sign(id)));

export async function issue(id: string, recovery: boolean) {
  return transaction(async client => {
    const { rows: [booking] } = await client.query(`
      SELECT b.valid_until > clock_timestamp() AS eligible, p.amount_paise=b.amount_paise AS paid
      FROM bookings b LEFT JOIN payments p ON p.booking_id=b.id WHERE b.id=$1 FOR UPDATE OF b
    `, [id]);
    if (!booking?.paid) return 'payment-unverified';
    const existing = await client.query('SELECT 1 FROM tickets WHERE booking_id=$1', [id]);
    if (existing.rowCount) return 'already-issued';
    if (!booking.eligible) {
      if (recovery) await event(client, id, 'recovery.escalated');
      return 'travel-window-expired';
    }
    await client.query('INSERT INTO tickets (booking_id,recovered) VALUES ($1,$2)', [id, recovery]);
    await event(client, id, 'ticket.issued');
    if (recovery) await event(client, id, 'recovery.completed');
    report(recovery ? 'recovery.completed' : 'ticket.issued', id);
    return 'issued';
  });
}

export async function charge(id: string) {
  const { rows: [booking] } = await pool.query('SELECT fault FROM bookings WHERE id=$1', [id]);
  if (!booking) return 'not-found';
  if (booking.fault === 'gateway-timeout') {
    await event(pool, id, 'payment.timeout');
    report('payment.timeout', id);
    await new Promise(resolve => setTimeout(resolve, 600));
    return 'timeout';
  }
  await transaction(async client => {
    const inserted = await client.query(`
      INSERT INTO payments (booking_id, amount_paise)
      SELECT id, amount_paise FROM bookings WHERE id=$1 ON CONFLICT DO NOTHING
    `, [id]);
    if (inserted.rowCount) await event(client, id, 'payment.committed');
  });
  report('payment.committed', id);
  if (booking.fault === 'lost-response') return 'disconnect';
  if (booking.fault === 'missing-webhook') return 'accepted';
  const deliveries = booking.fault === 'duplicate-webhook' ? 2 : 1;
  await Promise.all(Array.from({ length: deliveries }, async () => {
    const response = await post(process.env.BOOKING_URL ?? 'http://booking:4000',
      '/internal/webhook', { id, signature: sign(id) });
    const status = response.status;
    await response.body?.cancel();
    if (status >= 500) throw new Error('Confirmation failed');
  }));
  return 'accepted';
}

export async function confirm(id: string) {
  const booking = await evidence(id);
  if (!booking?.paid_at) return false;
  await event(pool, id, 'payment.confirmed');
  report('payment.confirmed', id);
  const response = await post(ticketUrl, '/internal/issue', { id, recovery: false });
  const ok = response.ok;
  await response.body?.cancel();
  if (!ok) throw new Error('Issuance failed');
  return true;
}

export async function book(station: string, fault: string) {
  const id = randomUUID();
  await pool.query(`
    INSERT INTO bookings (id, station, fault, amount_paise, valid_until, trace_id, span_id)
    VALUES ($1,$2,$3,1500,clock_timestamp()+interval '10 minutes',$4,$5)
  `, [id, station, fault, traceId(), spanId()]);
  report('booking.created', id, { station, fault });
  let status = 502;
  try {
    const response = await post(paymentUrl, '/internal/charge', { id });
    status = response.status === 504 ? 504 : response.ok ? 200 : 502;
    await response.body?.cancel();
  } catch {
    await event(pool, id, 'payment.response_unavailable');
    report('payment.response_unavailable', id);
  }
  await pool.query('UPDATE bookings SET http_status=$2 WHERE id=$1', [id, status]);
  return { id, status };
}
