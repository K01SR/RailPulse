import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { contract, event, evidence, pool, transaction } from './db.js';
import { post, report, span, spanId, traceId } from './telemetry.js';

export const paymentUrl = process.env.PAYMENT_URL ?? 'http://payment:4000';
export const ticketUrl = process.env.TICKET_URL ?? 'http://ticketing:4000';
const secret = process.env.WEBHOOK_SECRET ?? 'sentinel-local-sandbox';
const sign = (id: string) => createHmac('sha256', secret).update(id).digest('hex');
export const authentic = (id: string, signature: string) =>
  /^[a-f0-9]{64}$/.test(signature) && timingSafeEqual(Buffer.from(signature), Buffer.from(sign(id)));

export async function issue(id: string, recovery: boolean, requestRefund = false) {
  return transaction(async client => {
    const { rows: [booking] } = await client.query(`
      SELECT b.valid_until > clock_timestamp() AS eligible, b.fault, p.amount_paise=b.amount_paise AS paid
      FROM bookings b LEFT JOIN payments p ON p.booking_id=b.id WHERE b.id=$1 FOR UPDATE OF b
    `, [id]);
    if (!booking?.paid) {
      if (recovery && booking?.paid === false) await event(client, id, 'recovery.escalated');
      return 'payment-unverified';
    }
    const existing = await client.query('SELECT 1 FROM tickets WHERE booking_id=$1', [id]);
    if (existing.rowCount) return 'already-issued';
    const refunded = await client.query('SELECT 1 FROM refunds WHERE booking_id=$1', [id]);
    if (refunded.rowCount) return 'already-refunded';
    // The race scenario opens a simulated refund window early so both callers can compete.
    if (requestRefund && booking.eligible && booking.fault !== 'refund-race') return 'not-eligible';
    if (requestRefund || (recovery && !booking.eligible)) {
      await client.query(`
        INSERT INTO refunds (booking_id,amount_paise) SELECT booking_id,amount_paise FROM payments WHERE booking_id=$1
      `, [id]);
      await event(client, id, 'payment.refunded');
      report('payment.refunded', id, { reason: booking.eligible ? 'simulated-refund-request' : 'travel-window-expired' });
      return 'refunded';
    }
    if (!booking.eligible) return 'travel-window-expired';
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
  if (booking.fault === 'out-of-order') await deliverConfirmation(id);
  await transaction(async client => {
    const inserted = await client.query(`
      INSERT INTO payments (booking_id, amount_paise)
      SELECT id, amount_paise + CASE WHEN fault='amount-mismatch' THEN 500 ELSE 0 END
      FROM bookings WHERE id=$1 ON CONFLICT DO NOTHING
    `, [id]);
    if (inserted.rowCount) {
      await event(client, id, 'payment.committed');
      await client.query(`
        INSERT INTO assurance_jobs (booking_id,due_at)
        SELECT booking_id,paid_at + $2::int * interval '1 millisecond'
        FROM payments WHERE booking_id=$1
      `, [id, contract.rule.withinMs]);
      const suppressed = ['lost-response','missing-webhook'].includes(booking.fault);
      await client.query(`
        INSERT INTO payment_outbox (booking_id,state,available_at)
        VALUES ($1,$2,now()+$3::int * interval '1 millisecond')
      `, [id, suppressed ? 'suppressed' : 'pending', booking.fault === 'outbox-replay' ? 200 : 4000]);
    }
  });
  report('payment.committed', id);
  if (booking.fault === 'lost-response') return 'disconnect';
  if (['missing-webhook','outbox-replay'].includes(booking.fault)) return 'accepted';
  const deliveries = booking.fault === 'duplicate-webhook' ? 2 : 1;
  await Promise.all(Array.from({ length: deliveries }, () => deliverConfirmation(id)));
  await markSent(id);
  return 'accepted';
}

async function deliverConfirmation(id: string) {
  const response = await post(process.env.BOOKING_URL ?? 'http://booking:4000',
    '/internal/webhook', { id, signature: sign(id) });
  await response.body?.cancel();
  if (response.status >= 500 || (response.status >= 400 && response.status !== 409)) {
    throw new Error('Confirmation failed: HTTP ' + response.status);
  }
}

function markSent(id: string) {
  return pool.query("UPDATE payment_outbox SET state='sent',last_error=NULL WHERE booking_id=$1 AND state='pending'", [id]);
}

export async function retryConfirmations() {
  const { rows } = await pool.query<{ booking_id: string; attempts: number }>(`
    WITH batch AS (
      SELECT booking_id FROM payment_outbox WHERE state='pending' AND available_at<=now()
      ORDER BY available_at LIMIT 10 FOR UPDATE SKIP LOCKED
    )
    UPDATE payment_outbox outbox SET attempts=outbox.attempts+1, available_at=now()+interval '10 seconds'
    FROM batch WHERE outbox.booking_id=batch.booking_id RETURNING outbox.booking_id,outbox.attempts
  `);
  await Promise.all(rows.map(({ booking_id, attempts }) => span('payment.outbox.dispatch', { 'booking.id': booking_id }, async () => {
    try {
      await deliverConfirmation(booking_id);
      await markSent(booking_id);
    } catch (error) {
      const state = attempts >= 3 ? 'dead' : 'pending';
      await pool.query(`
        UPDATE payment_outbox SET state=$2,last_error=$3
        WHERE booking_id=$1 AND state='pending' AND attempts=$4
      `, [booking_id,state,error instanceof Error ? error.message : String(error),attempts]);
      report('payment.outbox.' + state, booking_id);
    }
  })));
}

export async function confirm(id: string) {
  const booking = await evidence(id);
  if (!booking) return false;
  if (!booking.paid_at) {
    await event(pool, id, 'payment.confirmation_deferred');
    report('payment.confirmation_deferred', id);
    return false;
  }
  await event(pool, id, 'payment.confirmed');
  report('payment.confirmed', id);
  const response = await post(ticketUrl, '/internal/issue', { id, recovery: false });
  const ok = response.ok;
  await response.body?.cancel();
  if (!ok) throw new Error('Issuance failed');
  return true;
}

export async function book(station: string, fault: string, channel: string, key: string | undefined) {
  const id = randomUUID();
  const inserted = await pool.query(`
    INSERT INTO bookings (id, station, fault, amount_paise, valid_until, trace_id, span_id, channel, request_key)
    VALUES ($1,$2,$3,1500,clock_timestamp()+CASE WHEN $3='expired-travel' THEN interval '2 seconds'
      ELSE interval '10 minutes' END,$4,$5,$6,$7)
    ON CONFLICT (request_key) DO NOTHING
  `, [id, station, fault, traceId(), spanId(), channel, key ?? null]);
  if (!inserted.rowCount) {
    const { rows: [existing] } = await pool.query(
      'SELECT id,http_status,station,fault,channel FROM bookings WHERE request_key=$1', [key],
    );
    if (existing.station !== station || existing.fault !== fault || existing.channel !== channel) {
      return { id: null, status: 409 };
    }
    return { id: existing.id as string, status: (existing.http_status ?? 202) as number };
  }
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
