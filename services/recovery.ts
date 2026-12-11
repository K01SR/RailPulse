import { pool } from './db.js';
import { ticketUrl } from './operations.js';
import { post, report, span } from './telemetry.js';

export const autoRecover = process.env.SENTINEL_AUTO_RECOVER === '1';

export async function requestResolution(id: string, action: 'recover' | 'refund') {
  return span('assurance.' + action, { 'booking.id': id, 'sentinel.priority': 'critical' }, async () => {
    try {
      const response = await post(ticketUrl, '/internal/issue', { id, recovery: true, refund: action === 'refund' });
      const { outcome } = await response.json() as { outcome: string };
      return { status: response.status, outcome };
    } catch {
      return { status: 502, outcome: 'recovery-response-unavailable' };
    }
  });
}

export async function runRecoveryJobs() {
  // Reserve a short lease in one statement. A restart can retry after the lease expires.
  const { rows } = await pool.query<{ booking_id: string; attempts: number }>(`
    WITH batch AS (
      SELECT booking_id FROM recovery_jobs WHERE state='pending' AND available_at <= now()
      ORDER BY available_at LIMIT 10 FOR UPDATE SKIP LOCKED
    )
    UPDATE recovery_jobs jobs SET attempts=jobs.attempts+1, available_at=now()+interval '15 seconds'
    FROM batch WHERE jobs.booking_id=batch.booking_id RETURNING jobs.booking_id,jobs.attempts
  `);
  await Promise.all(rows.map(async job => {
    const result = await requestResolution(job.booking_id, 'recover');
    const state = result.status < 300 ? 'complete'
      : result.status >= 500 && job.attempts < 3 ? 'pending' : 'escalated';
    await pool.query(`
      UPDATE recovery_jobs SET state=$2,last_outcome=$3
      WHERE booking_id=$1 AND attempts=$4
    `, [job.booking_id, state, result.outcome, job.attempts]);
    report('recovery.worker.' + state, job.booking_id, { outcome: result.outcome, attempt: job.attempts });
  }));
}
