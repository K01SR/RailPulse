import http from 'k6/http';
import { check } from 'k6';
import exec from 'k6/execution';

const count = Number(__ENV.TRANSACTIONS || 1000);
export const options = {
  scenarios: {
    mixed: { executor: 'shared-iterations', vus: Number(__ENV.VUS || 10), iterations: count, maxDuration: '45m' },
  },
  thresholds: { checks: ['rate==1'], iterations: ['count==' + count] },
};

export default function () {
  const base = __ENV.BASE_URL || 'http://booking:4000';
  const fault = exec.scenario.iterationInTest % 20 === 0 ? 'missing-ticket' : 'normal';
  const response = http.post(base + '/api/bookings', JSON.stringify({ station: 'Dadar', channel: 'app', fault }),
    { headers: { 'Content-Type': 'application/json' } });
  check(response, { 'booking returns a real HTTP 200': r => r.status === 200 && Boolean(r.json('id')) });
}
