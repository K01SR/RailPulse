import pg from 'pg';
import type { PoolClient } from 'pg';
import { defineContract } from '@sentinel-lab/sdk';

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 12 });
export const contract = defineContract({
  name: 'ticket-purchase', trigger: 'payment.confirmed', expected: 'ticket.issued',
  withinMs: 3000, correlateBy: 'booking_id',
});

export async function transaction<T>(run: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export const event = (client: Pick<PoolClient, 'query'>, id: string, name: string) =>
  client.query('INSERT INTO events (booking_id, name) VALUES ($1,$2)', [id, name]);

export interface EvidenceRow {
  id: string;
  station: string;
  fault: string;
  amount_paise: number;
  trace_id: string;
  valid_until: Date;
  booked_at: Date;
  http_status: number | null;
  paid_at: Date | null;
  issued_at: Date | null;
  recovered: boolean | null;
  detected_at: Date | null;
  investigation_trace_id: string | null;
  names: string[];
}

const evidenceQuery = `
SELECT b.*, p.paid_at, t.issued_at, t.recovered, v.detected_at,
       v.trace_id AS investigation_trace_id,
       ARRAY(SELECT name FROM events WHERE booking_id=b.id ORDER BY id) AS names
FROM bookings b LEFT JOIN payments p ON p.booking_id=b.id
LEFT JOIN tickets t ON t.booking_id=b.id LEFT JOIN violations v ON v.booking_id=b.id`;

export async function evidence(id: string, client: Pick<PoolClient, 'query'> = pool) {
  return (await client.query<EvidenceRow>(evidenceQuery + ' WHERE b.id=$1', [id])).rows[0];
}

export async function recentEvidence() {
  return (await pool.query<EvidenceRow>(evidenceQuery + ' ORDER BY b.booked_at DESC LIMIT 25')).rows;
}

export function assessment(row: EvidenceRow) {
  return contract.evaluate({
    key: row.id, triggerAt: row.paid_at?.getTime() ?? null,
    outcome: row.issued_at ? 'verified' : 'missing', events: new Set(row.names),
  });
}

export async function totals() {
  const { rows } = await pool.query(`
    SELECT count(*)::int AS transactions,
      count(*) FILTER (WHERE b.http_status IS NOT NULL)::int AS responses,
      count(*) FILTER (WHERE b.http_status BETWEEN 200 AND 299)::int AS http_ok,
      count(p.booking_id)::int AS paid,
      count(t.booking_id)::int AS fulfilled,
      count(*) FILTER (WHERE p.booking_id IS NOT NULL AND t.booking_id IS NULL)::int AS affected,
      coalesce(sum(p.amount_paise) FILTER (WHERE t.booking_id IS NULL),0)::int AS unresolved_paise,
      count(v.booking_id)::int AS violations,
      count(*) FILTER (WHERE v.booking_id IS NOT NULL AND t.booking_id IS NULL)::int AS open_violations,
      count(*) FILTER (WHERE t.recovered)::int AS recovered,
      coalesce(avg(EXTRACT(EPOCH FROM t.issued_at-v.detected_at)) FILTER
        (WHERE t.recovered AND v.booking_id IS NOT NULL),0)::float AS mean_resolution_seconds,
      coalesce(sum(greatest(0,EXTRACT(EPOCH FROM now()-p.paid_at)-$1::numeric/1000))
        FILTER (WHERE t.booking_id IS NULL),0)::float AS overdue_seconds
    FROM bookings b LEFT JOIN payments p ON p.booking_id=b.id
    LEFT JOIN tickets t ON t.booking_id=b.id LEFT JOIN violations v ON v.booking_id=b.id
  `, [contract.rule.withinMs]);
  return rows[0] as Record<string, number>;
}
