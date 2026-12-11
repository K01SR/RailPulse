import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { TraceEstimator } from './TraceEstimator.js';

type Booking = {
  id: string; station: string; fault: string; amount_paise: number; paid_amount_paise: number | null; http_status: number | null;
  trace_id: string; investigation_trace_id: string | null; paid_at: string | null;
  issued_at: string | null; refunded_at: string | null; detected_at: string | null; valid_until: string; recovered: boolean; names: string[];
  assurance: { status: string; missingEvents: string[] };
};
type State = {
  summary: Record<string, number>; recent: Booking[]; probes: Record<string, boolean>;
  lastScan: number | null; contract: { name: string; withinMs: number };
};

const faults = [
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
const stations = ['Churchgate', 'Dadar', 'Bandra', 'Andheri', 'Borivali', 'Thane', 'Kurla'];
const grafana = import.meta.env.VITE_GRAFANA_URL ?? window.location.protocol + '//' + window.location.hostname + ':3030';
const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
const percent = (n = 0, d = 0) => d ? (100 * n / d).toFixed(1) + '%' : '—';
const labels: Record<string, string> = { verified: 'Verified', violated: 'Missing ticket', pending: 'Checking', inactive: 'No payment', unknown: 'Unknown' };

async function api<T>(path: string, options?: RequestInit) {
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
const send = (method: string, data: object): RequestInit => ({
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
});

function TraceLink({ id, children }: { id: string; children: string }) {
  const params = new URLSearchParams({ schemaVersion: '1', panes: JSON.stringify({
    trace: { datasource: 'tempo', queries: [{ refId: 'A', query: id, queryType: 'traceql', datasource: { type: 'tempo', uid: 'tempo' } }],
      range: { from: 'now-1h', to: 'now' } },
  }) });
  return <a href={grafana + '/explore?' + params} target="_blank" rel="noreferrer">{children} ↗</a>;
}

function Investigation({ row, recover, busy }: { row: Booking; recover: (id: string) => void; busy: boolean }) {
  return <section className="panel evidence">
    <p className="eyebrow">TRANSACTION EVIDENCE</p>
    <h2>{row.station} booking</h2>
    <p className="mono wrap">{row.id}</p>
    <dl>
      <div><dt>HTTP response</dt><dd>{row.http_status ?? 'In progress'}</dd></div>
      <div><dt>Payment ledger</dt><dd>{row.refunded_at ? rupees.format(row.amount_paise / 100) + ' refunded' : row.paid_at ? rupees.format((row.paid_amount_paise ?? row.amount_paise) / 100) + ' committed' : 'No payment'}</dd></div>
      <div><dt>Ticket record</dt><dd>{row.recovered ? 'Recovered' : row.issued_at ? 'Issued' : 'Missing'}</dd></div>
      <div><dt>Travel window ends</dt><dd>{new Date(row.valid_until).toLocaleTimeString()}</dd></div>
    </dl>
    {row.assurance.missingEvents.length > 0 && <p className="warning">Missing events · {row.assurance.missingEvents.join(', ')}</p>}
    {row.names.length > 0 && <ol className="events">{row.names.map((name, index) => <li key={index}>{name}</li>)}</ol>}
    <div className="actions">
      {row.trace_id && <TraceLink id={row.trace_id}>Booking trace</TraceLink>}
      {row.investigation_trace_id && <TraceLink id={row.investigation_trace_id}>Violation trace</TraceLink>}
    </div>
    {row.assurance.status === 'violated' && row.detected_at && !row.refunded_at && <button className="primary" disabled={busy} onClick={() => recover(row.id)}>
      {Date.parse(row.valid_until) <= Date.now() ? 'Refund payment' : 'Recover ticket'}
    </button>}
  </section>;
}

function App() {
  const [state, setState] = useState<State>();
  const [fault, setFault] = useState('missing-ticket');
  const [station, setStation] = useState('Dadar');
  const [channel, setChannel] = useState('app');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [detail, setDetail] = useState<Booking>();
  const [status, setStatus] = useState('');
  const [connection, setConnection] = useState('');
  const refresh = async () => {
    try {
      setState(await api<State>('/api/state'));
      setConnection('');
    } catch {
      setConnection('Live data is unavailable. Retrying…');
    }
  };
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 1500);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    const load = async () => {
      try {
        const result = await api<Booking>('/api/bookings/' + selected);
        if (!cancelled) setDetail(result);
      } catch {
        if (!cancelled) setDetail(undefined);
      }
    };
    void load();
    const timer = setInterval(() => void load(), 1500);
    return () => { cancelled = true; clearInterval(timer); };
  }, [selected]);

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setStatus('');
    try { setStatus(await action()); }
    catch (error) { setStatus(error instanceof Error ? error.message : 'Action failed'); }
    finally { setBusy(false); await refresh(); }
  }

  async function simulate(count: number) {
    let firstId: string | undefined;
    for (let start = 0; start < count; start += 5) {
      const results = await Promise.all(Array.from({ length: Math.min(5, count - start) }, async () =>
        api<{ id: string; httpStatus: number }>('/api/bookings', send('POST', { fault, station, channel }))));
      firstId ??= results[0].id;
      setSelected(firstId);
    }
    return count === 1 ? 'Booking submitted. Evidence updates as Sentinel reconciles.' : count + ' passenger bookings submitted.';
  }

  const summary = state?.summary;
  const exporter = state?.probes.exporter_path;
  const degraded = state && Object.values(state.probes).some(up => !up);
  const stale = state?.lastScan == null || Date.now() - state.lastScan > 5000;
  const row = (detail?.id === selected ? detail : undefined) ?? state?.recent.find(item => item.id === selected);
  return <>
    <header><div className="frame brand"><span className="mark" aria-hidden="true">S</span><strong>Sentinel</strong><span className="divider"/><span className="environment">Mumbai Local</span>
      <a href={grafana} target="_blank" rel="noreferrer">Grafana ↗</a></div></header>
    <main className="frame">
      <div className="title"><p className="eyebrow">SENTINEL PLAYGROUND</p><h1>Transaction assurance lab</h1>
        <p>Run a Mumbai Local booking and compare its HTTP response with the payment and ticket records.</p></div>
      <div className="metrics">
        {[
          ['Transactions', summary?.transactions ?? '—', 'Bookings recorded'],
          ['HTTP success rate', percent(summary?.http_ok, summary?.responses), 'From completed responses'],
          ['Verified fulfilment', percent(summary?.fulfilled, summary?.paid), (summary?.fulfilled ?? 0) + ' of ' + (summary?.paid ?? 0) + ' paid bookings'],
          ['Unresolved money', summary ? rupees.format(summary.unresolved_paise / 100) : '—', (summary?.affected ?? 0) + ' affected bookings'],
        ].map(([name, value, note]) => <div className="metric panel" key={name}><p>{name}</p><strong>{value}</strong><small>{note}</small></div>)}
      </div>
      <div className={'pipeline ' + (degraded || stale ? 'warning' : '')}>
        <strong>{connection || (stale ? 'Reconciliation unavailable or stale' : degraded ? 'Telemetry degraded · ledger verification active' : 'Telemetry and reconciliation healthy')}</strong>
        <button disabled={busy || exporter === undefined} onClick={() => void run(async () => {
          await api('/api/telemetry', send('PUT', { enabled: !exporter }));
          return exporter ? 'OTLP connection interrupted.' : 'OTLP connection restored.';
        })}>{exporter === false ? 'Restore telemetry' : 'Interrupt telemetry'}</button>
      </div>
      <div className="workspace">
        <section className="panel controls">
          <p className="eyebrow">SIMULATION</p><h2>Inject a failure</h2>
          <label htmlFor="scenario">Scenario</label>
          <select id="scenario" value={fault} onChange={e => setFault(e.target.value)}>{faults.map(([id, name]) => <option value={id} key={id}>{name}</option>)}</select>
          <p className="hint">{faults.find(item => item[0] === fault)?.[2]}</p>
          <label htmlFor="station">Origin station</label>
          <select id="station" value={station} onChange={e => setStation(e.target.value)}>{stations.map(name => <option key={name}>{name}</option>)}</select>
          <label htmlFor="channel">Booking channel</label>
          <select id="channel" value={channel} onChange={e => setChannel(e.target.value)}>
            <option value="app">Mobile app</option><option value="kiosk">Station kiosk</option>
          </select>
          <div className="actions"><button className="primary" disabled={busy} onClick={() => void run(() => simulate(1))}>Run booking</button>
            <button disabled={busy} onClick={() => void run(() => simulate(25))}>Rush hour · 25</button></div>
          <p role="status" className="hint">{busy ? 'Running…' : status}</p>
        </section>
        <section className="panel ledger"><p className="eyebrow">BOOKING LEDGER</p><h2>Recent transactions</h2>
          {!state?.recent.length ? <p className="hint">Run a booking to see the recorded outcome here.</p> :
          <table><thead><tr><th>Booking / station</th><th>HTTP</th><th>Assurance</th></tr></thead><tbody>
            {state.recent.map(item => <tr key={item.id} className={selected === item.id ? 'selected' : ''}>
              <td><button className="row-link" aria-pressed={selected === item.id} onClick={() => setSelected(item.id)}>
                {item.station}<small className="mono">{item.id.slice(0, 8)}</small></button></td>
              <td className="mono">{item.http_status ?? '—'}</td><td><span className={'pill ' + item.assurance.status}>{item.refunded_at ? 'Refunded' : item.recovered ? 'Recovered' : labels[item.assurance.status]}</span></td>
            </tr>)}</tbody></table>}
        </section>
        {row && <Investigation row={row} busy={busy} recover={id => void run(async () => {
          const result = await api<{ outcome: string }>('/api/bookings/' + id + '/recover', { method: 'POST' });
          if (result.outcome === 'refunded' || result.outcome === 'already-refunded') return 'Original payment refunded.';
          return result.outcome === 'issued' ? 'Ticket recovered using the original payment.' : 'Ticket already exists.';
        })}/>}
      </div>
      <TraceEstimator />
      <footer>Contract · {state?.contract.name ?? 'ticket-purchase'} <span>Payment confirmed → ticket issued within {((state?.contract.withinMs ?? 3000) / 1000)}s</span></footer>
    </main>
  </>;
}

createRoot(document.getElementById('root')!).render(<App />);
