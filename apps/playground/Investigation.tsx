import { useState } from 'react';
import { faults, grafana, outcome, resolution, rupees, traceUrl } from './lab.js';
import type { Booking } from './lab.js';

export function Investigation({ row, now, busy, onRecover }: {
  row?: Booking; now: number; busy: boolean; onRecover: (id: string) => void;
}) {
  const [copyMessage, setCopyMessage] = useState('');
  if (!row) {
    return <section className="panel evidence empty-evidence" aria-labelledby="evidence-title">
      <h2 id="evidence-title" tabIndex={-1}>Transaction evidence</h2>
      <div className="evidence-grid placeholder">
        {['HTTP response', 'Payment ledger', 'Ticket record'].map(label =>
          <div className="evidence-cell" key={label}><span>{label}</span><strong>—</strong></div>)}
      </div>
      <p className="hint">Run a booking or select one from the ledger to compare the response with what was stored.</p>
    </section>;
  }

  const status = outcome(row);
  const next = resolution(row, now);
  const amount = rupees.format((row.paid_amount_paise ?? row.amount_paise) / 100);
  const investigativeLink = new URL(grafana + '/d/investigation');
  investigativeLink.searchParams.set('var-booking', row.id);
  const discrepancy = row.http_status === 200 && row.paid_at && row.detected_at && !row.issued_at && !row.refunded_at;

  async function copyId() {
    if (!row) return;
    try {
      await navigator.clipboard.writeText(row.id);
      setCopyMessage('Booking ID copied');
    } catch {
      setCopyMessage('Select the booking ID above to copy it manually.');
    }
  }

  return <section className="panel evidence" aria-labelledby="evidence-title">
    <div className="panel-heading">
      <div><p className="eyebrow">TRANSACTION EVIDENCE</p><h2 id="evidence-title" tabIndex={-1}>{row.station} booking</h2></div>
      <span className={'pill ' + status.tone}>{status.label}</span>
    </div>
    <div className="identity">
      <code>{row.id}</code>
      <button className="quiet" onClick={() => void copyId()}>Copy ID</button>
    </div>
    <div role="status" className="hint">{copyMessage}</div>
    <dl className="evidence-grid">
      <div className="evidence-cell"><dt>HTTP response</dt><dd>{row.http_status ?? 'In progress'}</dd></div>
      <div className="evidence-cell"><dt>Payment ledger</dt><dd>{row.refunded_at ? amount + ' refunded' : row.paid_at ? amount + ' committed' : 'No payment'}</dd></div>
      <div className="evidence-cell"><dt>Ticket record</dt><dd>{row.recovered ? 'Recovered' : row.issued_at ? 'Issued' : 'Missing'}</dd></div>
    </dl>
    {discrepancy && <p className="discrepancy">HTTP 200 acknowledged the booking. The payment exists, but the ticket record is missing.</p>}
    <div className="next-action">
      <p>{next.text}</p>
      {next.action && <button className="primary" disabled={busy} onClick={() => onRecover(row.id)}>{next.action}</button>}
    </div>
    <div className="trace-links">
      {row.trace_id && <a href={traceUrl(row.trace_id)} target="_blank" rel="noreferrer">Booking trace ↗</a>}
      {row.investigation_trace_id && <a href={traceUrl(row.investigation_trace_id)} target="_blank" rel="noreferrer">Violation trace ↗</a>}
      <a href={investigativeLink.href} target="_blank" rel="noreferrer">Find booking logs ↗</a>
    </div>
    <details className="event-detail">
      <summary>Event history <span>{row.names.length}</span></summary>
      <p className="hint">{faults.find(([id]) => id === row.fault)?.[1] ?? row.fault} · {row.channel === 'kiosk' ? 'Station kiosk' : 'Mobile app'}</p>
      <p className="hint">Travel window ends at {new Date(row.valid_until).toLocaleTimeString()}.</p>
      {row.assurance.missingEvents.length > 0 && <p className="hint">Missing events: {row.assurance.missingEvents.join(', ')}</p>}
      {row.names.length ? <ol className="events">{row.names.map((name, index) => <li key={index}>{name}</li>)}</ol> : <p className="hint">No events recorded yet.</p>}
    </details>
  </section>;
}
