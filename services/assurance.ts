import { createWorker } from '@sentinel-lab/sdk';
import { contract, evidence, pool, transaction } from './db.js';
import { autoRecover } from './recovery.js';
import { report, span, traceId } from './telemetry.js';

export async function backfillJobs() {
  await pool.query(`
    INSERT INTO assurance_jobs (booking_id, due_at, checked_at, state)
    SELECT p.booking_id, p.paid_at + $1::int * interval '1 millisecond',
      CASE WHEN t.booking_id IS NOT NULL OR v.booking_id IS NOT NULL THEN now() END,
      CASE WHEN v.booking_id IS NOT NULL THEN 'violated'
           WHEN t.booking_id IS NOT NULL THEN 'verified' ELSE 'pending' END
    FROM payments p LEFT JOIN tickets t ON t.booking_id=p.booking_id
    LEFT JOIN violations v ON v.booking_id=p.booking_id
    ON CONFLICT DO NOTHING
  `, [contract.rule.withinMs]);
}

export function bookingWorker(onViolation: (id: string) => void) {
  return createWorker({
    async runDue(check) {
      const { rows } = await pool.query<{booking_id: string}>(`
        SELECT booking_id FROM assurance_jobs
        WHERE state IN ('pending','unknown') AND due_at <= now()
        ORDER BY due_at LIMIT 100
      `);
      await Promise.all(rows.map(({ booking_id: id }) => transaction(async client => {
        const { rowCount } = await client.query(`
          SELECT 1 FROM assurance_jobs WHERE booking_id=$1
          AND state IN ('pending','unknown') AND due_at <= now()
          FOR UPDATE SKIP LOCKED
        `, [id]);
        if (!rowCount) return;
        await client.query('SELECT id FROM bookings WHERE id=$1 FOR UPDATE', [id]);
        const row = await evidence(id, client);
        if (!row?.paid_at) throw new Error('Assurance job has no authoritative payment');
        const epoch = row.paid_at.getTime();
        // The lab deliberately serves an old snapshot on the first stale-evidence check.
        const { rows: [job] } = await client.query('SELECT attempts FROM assurance_jobs WHERE booking_id=$1', [id]);
        const observedAt = Date.now() - (row.fault === 'stale-evidence' && job.attempts === 0 ? 30000 : 0);
        const finding = await check({ definition: contract.rule, key: id, triggeredAt: epoch }, async () => ({
          observedAt, outcome: row.issued_at ? 'verified' : 'missing',
          outcomeAt: row.issued_at?.getTime(), events: new Set(row.names),
        }));
        await client.query(`
          UPDATE assurance_jobs SET state=$2, checked_at=now(), attempts=attempts+1,
          due_at=CASE WHEN $2 IN ('unknown','pending') THEN now()+interval '2 seconds' ELSE due_at END
          WHERE booking_id=$1
        `, [id, finding.status]);
        if (finding.status !== 'violated') return;
        const links = /^[a-f0-9]{32}$/.test(row.trace_id) && /^[a-f0-9]{16}$/.test(row.span_id)
          ? [{ context: { traceId: row.trace_id, spanId: row.span_id, traceFlags: 1 } }] : [];
        return span('assurance.violation', { 'booking.id': id, 'sentinel.priority': 'critical' }, async () => {
          const inserted = await client.query(`
            INSERT INTO violations (booking_id,trace_id) VALUES ($1,$2) ON CONFLICT DO NOTHING
          `, [id, traceId()]);
          if (!inserted.rowCount) return;
          if (autoRecover && !row.issued_at) {
            await client.query('INSERT INTO recovery_jobs (booking_id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
          }
          report('assurance.violation', id, { station: row.station, fault: row.fault });
          onViolation(traceId());
        }, { links });
      })));
      return rows.length;
    },
  }, { maxAgeMs: 5000 });
}
