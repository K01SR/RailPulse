export type Booking = {
  id: string; station: string; channel: string; fault: string; amount_paise: number; paid_amount_paise: number | null; http_status: number | null;
  job_state: string | null; trace_id: string; investigation_trace_id: string | null; paid_at: string | null;
  issued_at: string | null; refunded_at: string | null; detected_at: string | null; valid_until: string; recovered: boolean; names: string[];
  assurance: { status: string; missingEvents: string[] };
};
export type State = {
  summary: Record<string, number>; recent: Booking[]; probes: Record<string, boolean>;
  lastScan: number | null; contract: { name: string; withinMs: number };
};

export const faults = [
  ['normal', 'Normal operation', 'Record the payment and issue a ticket.'],
  ['missing-ticket', 'Silent ticket failure', 'Return HTTP 200 without saving the ticket.'],
  ['lost-response', 'Lost payment response', 'Commit payment, then close the connection.'],
  ['missing-webhook', 'Missing payment webhook', 'Commit payment without sending confirmation.'],
  ['duplicate-webhook', 'Duplicate payment webhook', 'Deliver the same confirmation twice.'],
  ['gateway-timeout', 'Payment gateway timeout', 'Time out before any payment is committed.'],
  ['outbox-replay', 'Deferred payment confirmation', 'Send the confirmation from the durable outbox.'],
  ['out-of-order', 'Out-of-order confirmation', 'Deliver confirmation before payment commits, then redeliver.'],
  ['stale-evidence', 'Stale evidence', 'Return a stale snapshot on the first verification attempt.'],
  ['expired-travel', 'Expired travel window', 'Close the travel window before recovery is available.'],
  ['refund-race', 'Concurrent refund and recovery', 'Allow eligible refund and ticket requests to race in RailBench.'],
  ['amount-mismatch', 'Payment amount mismatch', 'Capture the wrong fare and block ticket issuance.'],
  ['phantom-ticket', 'Ticket event without a record', 'Emit a ticket-issued event without storing the ticket.'],
  ['late-ticket', 'Ticket issued after deadline', 'Delay the authoritative ticket record past the contract deadline.'],
  ['recovery-disconnect', 'Recovery response lost', 'Issue the recovered ticket, then close the connection before replying.'],
];
export const stations = ['Churchgate', 'Dadar', 'Bandra', 'Andheri', 'Borivali', 'Thane', 'Kurla'];
export const grafana = import.meta.env.VITE_GRAFANA_URL ?? window.location.protocol + '//' + window.location.hostname + ':3030';
export const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
export const percent = (n = 0, d = 0) => d ? (100 * n / d).toFixed(1) + '%' : '—';


export async function api<T>(path: string, options?: RequestInit) {
  const response = await fetch(path, { ...options, signal: AbortSignal.timeout(5000) });
  const data = await response.json();
  if (!response.ok && !data.id) {
    const message = data.outcome === 'recovery-response-unavailable'
      ? 'Recovery response was lost. Check the updated ticket record before retrying.'
      : data.error ?? data.outcome ?? 'Request failed';
    throw new Error(message);
  }
  return data as T;
}
export const send = (method: string, data: object): RequestInit => ({
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
});

export function outcome(row: Booking) {
  if (row.refunded_at) return { label: 'Refunded', tone: 'good' };
  if (row.recovered) return { label: 'Recovered', tone: 'good' };
  if (row.issued_at && row.detected_at) return { label: 'Issued after breach', tone: 'caution' };
  if (row.issued_at) return { label: 'Ticket issued', tone: 'good' };
  if (row.paid_at && row.paid_amount_paise !== row.amount_paise) return { label: 'Fare mismatch', tone: 'bad' };
  if (row.job_state === 'unknown') return { label: 'Evidence stale', tone: 'caution' };
  if (row.detected_at) return { label: 'Missing ticket', tone: 'bad' };
  if (row.paid_at) return { label: 'Checking deadline', tone: 'caution' };
  if (row.http_status == null) return { label: 'In progress', tone: 'neutral' };
  return { label: 'No payment', tone: 'neutral' };
}

export function resolution(row: Booking, now: number) {
  if (row.refunded_at) return { text: 'The original payment was refunded. No ticket was issued.' };
  if (row.issued_at) {
    return { text: row.recovered ? 'Sentinel issued a ticket using the original payment.'
      : row.detected_at ? 'The ticket exists. The original deadline breach stays in the ledger.'
      : 'The ticket is recorded. This booking needs no recovery.' };
  }
  if (!row.paid_at) return { text: 'There is no captured payment to recover. Check the HTTP response and event history.' };
  if (row.paid_amount_paise !== row.amount_paise) {
    return { text: 'The captured amount differs from the expected fare. Escalate this booking for review.' };
  }
  if (row.job_state === 'unknown') return { text: 'The evidence is stale. Wait for Sentinel to check it again.' };
  if (!row.detected_at) return { text: 'Wait for a recorded breach before attempting recovery.' };
  return Date.parse(row.valid_until) <= now
    ? { text: 'The travel window has expired. Refund the original payment.', action: 'Refund payment' }
    : { text: 'The payment is verified and the travel window is open. Recover the ticket using this payment.', action: 'Recover ticket' };
}

export function traceUrl(id: string) {
  const params = new URLSearchParams({
    schemaVersion: '1',
    panes: JSON.stringify({
      trace: {
        datasource: 'tempo',
        queries: [{ refId: 'A', query: id, queryType: 'traceql', datasource: { type: 'tempo', uid: 'tempo' } }],
        range: { from: 'now-1h', to: 'now' },
      },
    }),
  });
  return grafana + '/explore?' + params;
}
