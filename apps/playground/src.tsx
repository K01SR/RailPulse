import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { TraceEstimator } from './TraceEstimator.js';
import { Investigation } from './Investigation.js';
import { api, faults, grafana, outcome, percent, rupees, send, stations } from './lab.js';
import type { Booking, State } from './lab.js';

const steps = ['Run a baseline', 'Inject a silent failure', 'Investigate & recover'];

function useBooking(id: string | undefined) {
  const [record, setRecord] = useState<Booking>();
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const result = await api<Booking>('/api/bookings/' + id);
        if (!cancelled) setRecord(result);
      } catch { /* The recent ledger is still available during a detail retry. */ }
      if (!cancelled) timer = setTimeout(() => void load(), 1100);
    };
    void load();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [id]);
  return record?.id === id ? record : undefined;
}

function Ledger({ rows, ready, selected, onSelect }: {
  rows: Booking[]; ready: boolean; selected?: string; onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [unresolvedOnly, setUnresolvedOnly] = useState(false);
  const visible = rows.filter(row => {
    const unpaidObligation = row.paid_at && !row.issued_at && !row.refunded_at;
    const text = [row.id, row.station, faults.find(([id]) => id === row.fault)?.[1]].join(' ').toLowerCase();
    return (!unresolvedOnly || unpaidObligation) && text.includes(query.trim().toLowerCase());
  });
  return <section className="panel ledger" aria-labelledby="ledger-title">
    <div className="panel-heading"><div><h2 id="ledger-title">Booking ledger</h2>
      <p className="hint">Select a booking to inspect its records. Showing up to 25 recent transactions.</p></div></div>
    <div className="ledger-toolbar">
      <label className="search">Find a booking<input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Station, scenario or ID" /></label>
      <label className="toggle"><input type="checkbox" checked={unresolvedOnly} onChange={event => setUnresolvedOnly(event.target.checked)} /> Unresolved only</label>
    </div>
    {!visible.length ? <p className="empty-list">{!ready ? 'Loading bookings…' : rows.length ? 'No recent bookings match this filter.' : 'Run your first booking to fill the ledger.'}</p> :
      <table>
        <thead><tr><th scope="col">Booking</th><th className="scenario-column" scope="col">Scenario</th><th scope="col">HTTP</th><th scope="col">Outcome</th></tr></thead>
        <tbody>{visible.map(row => {
          const status = outcome(row);
          return <tr key={row.id} className={selected === row.id ? 'selected' : ''}>
            <td><button className="row-link" aria-pressed={selected === row.id} onClick={() => onSelect(row.id)}>
              {row.station}<small className="mono">{row.id.slice(0, 8)}</small></button></td>
            <td className="scenario-column">{faults.find(([id]) => id === row.fault)?.[1]}</td>
            <td className="mono">{row.http_status ?? '—'}</td><td><span className={'pill ' + status.tone}>{status.label}</span></td>
          </tr>;
        })}</tbody>
      </table>}
  </section>;
}

function App() {
  const [state, setState] = useState<State>();
  const [mode, setMode] = useState<'guided' | 'sandbox'>('guided');
  const [fault, setFault] = useState('missing-ticket');
  const [station, setStation] = useState('Dadar');
  const [channel, setChannel] = useState('app');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [baseline, setBaseline] = useState<string>();
  const [incident, setIncident] = useState<string>();
  const [status, setStatus] = useState('');
  const [connection, setConnection] = useState('');
  const [confirmInterrupt, setConfirmInterrupt] = useState(false);
  const requestNumber = useRef(0);
  const actionInProgress = useRef(false);
  const detail = useBooking(selected);
  const baselineDetail = useBooking(baseline && baseline !== selected ? baseline : undefined);
  const incidentDetail = useBooking(incident && incident !== selected ? incident : undefined);

  const refresh = async () => {
    const request = ++requestNumber.current;
    try {
      const result = await api<State>('/api/state');
      if (request !== requestNumber.current) return;
      setState(result);
      setConnection('');
    } catch {
      if (request === requestNumber.current) setConnection('Live data is unavailable. Retrying…');
    }
  };
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await refresh();
      if (!stop) timer = setTimeout(() => void poll(), 1100);
    };
    void poll();
    return () => { stop = true; clearTimeout(timer); ++requestNumber.current; };
  }, []);

  const recent = state?.recent ?? [];
  const lookup = (id?: string) => [detail, baselineDetail, incidentDetail, ...recent].find(item => item && item.id === id);
  const baselineRow = lookup(baseline);
  const incidentRow = lookup(incident);
  const row = lookup(selected);
  const baselineDone = Boolean(baselineRow?.issued_at && baselineRow.http_status === 200);
  const incidentDetected = Boolean(incidentRow?.detected_at);
  const complete = incidentDetected && Boolean(incidentRow?.issued_at || incidentRow?.refunded_at);
  const step = !baselineDone ? 0 : !incidentDetected ? 1 : 2;
  const online = Boolean(state && !connection);
  const disabled = busy || !online;
  const exporter = state?.probes.exporter_path;
  const degraded = Boolean(state && Object.values(state.probes).some(up => !up));
  const now = Date.now();
  const stale = state?.lastScan == null || now - state.lastScan > 5000;
  const seconds = (state?.contract.withinMs ?? 3000) / 1000;

  async function run(action: () => Promise<string>) {
    if (actionInProgress.current || !online) return;
    actionInProgress.current = true;
    setBusy(true);
    setStatus('');
    try { setStatus(await action()); }
    catch (error) { setStatus(error instanceof Error ? error.message : 'Action failed'); }
    finally {
      await refresh();
      actionInProgress.current = false;
      setBusy(false);
    }
  }

  function book(scenario: string) {
    return api<{ id: string; httpStatus: number }>('/api/bookings', send('POST', { fault: scenario, station, channel }));
  }

  function guideBooking() {
    void run(async () => {
      const result = await book(step === 0 ? 'normal' : 'missing-ticket');
      if (step === 0) setBaseline(result.id);
      else setIncident(result.id);
      setSelected(result.id);
      return 'Booking returned HTTP ' + result.httpStatus + '.';
    });
  }

  function sandboxBooking(count: number) {
    void run(async () => {
      let firstId: string | undefined;
      let submitted = 0;
      for (let start = 0; start < count; start += 5) {
        const batch = await Promise.allSettled(Array.from({ length: Math.min(5, count - start) }, () => book(fault)));
        for (const result of batch) {
          if (result.status !== 'fulfilled') continue;
          if (!firstId) { firstId = result.value.id; setSelected(firstId); }
          if (count === 1) return 'Booking returned HTTP ' + result.value.httpStatus + '.';
          submitted++;
        }
        if (batch.some(result => result.status === 'rejected')) {
          throw new Error(submitted + ' booking responses received. The request stopped early; check the ledger before retrying.');
        }
      }
      return submitted + ' booking responses received.';
    });
  }

  function recover(id: string) {
    void run(async () => {
      const result = await api<{ outcome: string }>('/api/bookings/' + id + '/recover', { method: 'POST' });
      if (result.outcome === 'refunded' || result.outcome === 'already-refunded') return 'Original payment refunded.';
      return result.outcome === 'issued' ? 'Ticket recovered using the original payment.' : 'Ticket already exists.';
    });
  }

  function inspectBooking(id: string) {
    setSelected(id);
    requestAnimationFrame(() => document.getElementById('evidence-title')?.focus());
  }

  function toggleTelemetry(enabled: boolean) {
    void run(async () => {
      await api('/api/telemetry', send('PUT', { enabled }));
      setConfirmInterrupt(false);
      return enabled ? 'Telemetry connection restored.' : 'Telemetry connection interrupted. Ledger verification continues.';
    });
  }

  const summary = state?.summary;
  const waitingForBaseline = !!baseline && (!baselineRow || baselineRow.http_status == null);
  const waitingForBreach = !!incident && !incidentDetected && (!incidentRow || !!incidentRow.paid_at);
  return <>
    <header className="topbar"><div className="frame brand">
      <a className="brand-name" href="#top"><span className="mark" aria-hidden="true">S</span>Sentinel</a>
      <span className="environment">Mumbai Local Lab</span>
      <a className="grafana-link" href={grafana} target="_blank" rel="noreferrer">Open Grafana ↗</a>
    </div></header>
    <main id="top" className="frame">
      <div className="title">
        <div><p className="eyebrow">TRANSACTION ASSURANCE LAB</p><h1>Did the ticket issue?</h1>
          <p>Compare what the booking API returned with what the payment and ticket ledgers recorded.</p></div>
        <div className="contract"><span className="eyebrow">ACTIVE CONTRACT</span><strong>Payment → Ticket</strong><span>Ticket due within {seconds} seconds</span></div>
      </div>

      <div className="mode-switch" role="group" aria-label="Experiment mode">
        <button aria-pressed={mode === 'guided'} onClick={() => setMode('guided')}>Guided walkthrough</button>
        <button aria-pressed={mode === 'sandbox'} onClick={() => setMode('sandbox')}>Free experiment</button>
      </div>
      <div className="workspace">
        <section className="panel controls" aria-labelledby="control-title">
          {mode === 'guided' ? <>
            <p className="eyebrow">WALKTHROUGH</p><h2 id="control-title">Follow one booking failure</h2>
            <ol className="steps">
              {steps.map((label, index) => {
                const done = [baselineDone, incidentDetected, complete][index];
                const current = !done && step === index;
                return <li key={label} aria-current={current ? 'step' : undefined} className={done ? 'done' : current ? 'current' : ''}>
                  <span className="step-number" aria-hidden="true">{done ? '✓' : index + 1}</span>
                  <span>{label}{done && <small>Complete</small>}{current && <small>Current step</small>}</span>
                </li>;
              })}
            </ol>
            <div className="guide-current">
              {complete ? <>
                <h3>Walkthrough complete</h3>
                <p>The booking is resolved. The breach remains in the incident history.</p>
              </> : step === 0 ? <>
                <h3>Establish a healthy booking</h3>
                <p>{waitingForBaseline ? 'Waiting for the payment and ticket records.' : 'Start with normal operation to see the expected payment and ticket records.'}</p>
                <button className="primary" disabled={disabled || waitingForBaseline} onClick={guideBooking}>Run baseline</button>
              </> : step === 1 ? <>
                <h3>Make the ticket go missing</h3>
                <p>{waitingForBreach ? (stale ? 'Reconciliation is stale. Wait for the worker to come back online.' : 'Payment was accepted. Wait for Sentinel to record the missing ticket.') : 'This booking returns HTTP 200 but skips the ticket insert.'}</p>
                <button className="primary" disabled={disabled || waitingForBreach} onClick={guideBooking}>Run silent failure</button>
              </> : <>
                <h3>Compare the evidence</h3>
                <p>Check HTTP, payment, and ticket records side by side. To show the Grafana alert, leave the breach open until it fires.</p>
                <a href={grafana + '/alerting/grafana/unfulfilled/view'} target="_blank" rel="noreferrer">View Grafana alert ↗</a>
              </>}
              {incident && selected !== incident && <button className="quiet" onClick={() => inspectBooking(incident)}>Show walkthrough booking</button>}
              {incident && selected === incident && <a className="jump" href="#evidence-title">Go to booking evidence ↓</a>}
            </div>
            {(baseline || incident) && <button className="quiet restart" disabled={busy} onClick={() => {
              setBaseline(undefined); setIncident(undefined); setSelected(undefined); setStatus('');
            }}>Restart walkthrough</button>}
            {(baseline || incident) && <p className="hint">Restarts the steps and keeps your booking records.</p>}
          </> : <>
            <p className="eyebrow">SIMULATION</p><h2 id="control-title">Choose an experiment</h2>
            <label htmlFor="scenario">Scenario</label>
            <select id="scenario" value={fault} disabled={busy} aria-describedby="scenario-hint" onChange={e => setFault(e.target.value)}>
              {faults.map(([id, name]) => <option value={id} key={id}>{name}</option>)}
            </select>
            <p id="scenario-hint" className="hint">{faults.find(item => item[0] === fault)?.[2]}</p>
            <div className="fields">
              <div><label htmlFor="station">Origin station</label><select id="station" value={station} disabled={busy} onChange={e => setStation(e.target.value)}>
                {stations.map(name => <option key={name}>{name}</option>)}</select></div>
              <div><label htmlFor="channel">Booking channel</label><select id="channel" value={channel} disabled={busy} onChange={e => setChannel(e.target.value)}>
                <option value="app">Mobile app</option><option value="kiosk">Station kiosk</option></select></div>
            </div>
            <div className="actions"><button className="primary" disabled={disabled} onClick={() => sandboxBooking(1)}>Run booking</button>
              <button disabled={disabled} onClick={() => sandboxBooking(25)}>Run 25 bookings</button></div>
            <p className="hint">Use one booking to inspect a failure. A batch adds 25 bookings to the shared ledger.</p>
          </>}
          <p role="status" className="feedback">{busy ? 'Working…' : status || connection}</p>
        </section>
        <Investigation key={row?.id} row={row} now={now} busy={disabled} onRecover={recover} />
      </div>

      <section className="impact" aria-labelledby="impact-title">
        <div className="panel-heading"><div><h2 id="impact-title">Live lab totals</h2><p className="hint">Across all bookings saved in this lab.</p></div>
          <span className={'pill ' + (degraded || stale || connection ? 'caution' : 'good')}>{connection ? 'Live data offline' : stale ? 'Waiting for reconciliation' : degraded ? 'Telemetry degraded' : 'Telemetry and reconciliation healthy'}</span>
        </div>
        <div className="metrics">
          {[
            ['Transactions', summary?.transactions ?? '—', 'Bookings recorded'],
            ['HTTP success rate', percent(summary?.http_ok, summary?.responses), 'Completed HTTP responses'],
            ['Verified fulfilment', percent(summary?.fulfilled, summary?.paid), summary ? summary.fulfilled + ' of ' + summary.paid + ' paid bookings' : 'Paid bookings with a ticket'],
            ['Unresolved money', summary ? rupees.format(summary.unresolved_paise / 100) : '—', summary ? summary.affected + ' affected bookings' : 'Paid bookings awaiting resolution'],
          ].map(([label, value, note]) => <div className="metric panel" key={label}><p>{label}</p><strong>{value}</strong><small>{note}</small></div>)}
        </div>
      </section>
      <Ledger rows={recent} ready={!!state} selected={selected} onSelect={inspectBooking} />
      <details className="panel tools" open={exporter === false || undefined}>
        <summary>Telemetry controls <span className={'pill ' + (degraded || stale ? 'caution' : 'good')}>{connection ? 'Offline' : stale ? 'Waiting for reconciliation' : degraded ? 'Degraded' : 'Healthy'}</span></summary>
        <div className="tools-content">
          <strong>{connection || (stale ? 'Reconciliation unavailable or stale' : degraded ? 'Telemetry degraded · ledger verification active' : 'Telemetry and reconciliation healthy')}</strong>
          <p className="hint">Interrupting telemetry affects every booking in this lab. Restore the connection before trying to inspect new traces.</p>
          {exporter === false ? <button className="primary" disabled={disabled} onClick={() => toggleTelemetry(true)}>Restore telemetry</button>
            : confirmInterrupt ? <div className="actions"><button className="danger" disabled={disabled} onClick={() => toggleTelemetry(false)}>Confirm interruption</button><button onClick={() => setConfirmInterrupt(false)}>Cancel</button></div>
            : <button disabled={disabled || exporter === undefined} onClick={() => setConfirmInterrupt(true)}>Interrupt telemetry</button>}
        </div>
      </details>
      <TraceEstimator />
      <footer>Sentinel · Mumbai Local simulation</footer>
    </main>
  </>;
}

createRoot(document.getElementById('root')!).render(<App />);
