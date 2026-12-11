import http from 'k6/http';
import { check } from 'k6';

export const options = {
  scenarios: {
    rush: {
      executor: 'constant-arrival-rate', rate: Number(__ENV.RATE || 10),
      timeUnit: '1s', duration: __ENV.DURATION || '15s', preAllocatedVUs: 10, maxVUs: 30,
    },
  },
  thresholds: { checks: ['rate>0.99'], http_req_duration: ['p(95)<1000'], dropped_iterations: ['count==0'] },
};

const stations = ['Churchgate', 'Dadar', 'Bandra', 'Andheri', 'Borivali'];
export default function () {
  const base = __ENV.BASE_URL || 'http://booking:4000';
  const station = stations[Math.floor(Math.random() * stations.length)];
  const response = http.post(base + '/api/bookings', JSON.stringify({ station, fault: 'normal' }),
    { headers: { 'Content-Type': 'application/json' } });
  check(response, { 'passenger booking succeeded': r => r.status === 200 && Boolean(r.json('id')) });
}
