import { useState } from 'react';

const format = new Intl.NumberFormat('en-IN');

export function TraceEstimator() {
  const [daily, setDaily] = useState(100000);
  const [critical, setCritical] = useState(2);
  const [rate, setRate] = useState(5);
  const retained = Math.round(daily * (critical / 100 + (1 - critical / 100) * rate / 100));
  const reduction = daily ? 100 * (daily - retained) / daily : 0;
  return <details className="panel estimate">
    <summary>Estimate trace retention</summary>
    <p className="hint">This estimate assumes critical traces are identifiable before the sampling decision. It does not estimate stored bytes or recover traces that have already been dropped.</p>
    <div className="estimate-inputs">
      <label>Daily traces<input type="number" min={0} max={1e9} value={daily}
        onChange={event => setDaily(Math.max(0, Math.min(1e9, Number(event.target.value))))}/></label>
      <label>Critical traces (%)<input type="number" min={0} max={100} value={critical}
        onChange={event => setCritical(Math.max(0, Math.min(100, Number(event.target.value))))}/></label>
      <label>Healthy traces retained (%)<input type="number" min={0} max={100} value={rate}
        onChange={event => setRate(Math.max(0, Math.min(100, Number(event.target.value))))}/></label>
    </div>
    <output>{format.format(retained)} traces retained per day · {reduction.toFixed(1)}% fewer traces</output>
  </details>;
}
