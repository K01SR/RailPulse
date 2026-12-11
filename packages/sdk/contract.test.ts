import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { defineContract } from './index.js';

const contract = defineContract({
  name: 'test', trigger: 'paid', expected: 'issued', withinMs: 5, correlateBy: 'id',
});
const evidence = { key: 'booking', triggerAt: 10, events: new Set(['issued']) };

test('an event alone cannot verify an outcome and the deadline is inclusive', () => {
  assert.equal(contract.evaluate({ ...evidence, outcome: 'missing' }, 14).status, 'pending');
  assert.equal(contract.evaluate({ ...evidence, outcome: 'missing' }, 15).status, 'violated');
});
test('missing confirmation is detectable from authoritative evidence', () => {
  assert.deepEqual(contract.evaluate({ ...evidence, outcome: 'verified' }, 15).missingEvents, ['paid']);
  assert.equal(contract.evaluate({ ...evidence, outcome: 'unknown' }, 15).status, 'unknown');
});

import { createWorker } from './index.js';
import type { EvidenceSnapshot } from './index.js';

test('worker retries stale or unavailable evidence and detects late outcomes', async () => {
  const results: string[] = [];
  const snapshots: (() => Promise<EvidenceSnapshot>)[] = [
    async () => ({ observedAt: 10, outcome: 'missing', events: new Set() }),
    async () => { throw new Error('store down'); },
    async () => ({ observedAt: 20, outcome: 'verified', outcomeAt: 18, events: new Set(['issued']) }),
    async () => ({ observedAt: 20, outcome: 'verified', outcomeAt: 14, events: new Set(['issued']) }),
  ];
  const worker = createWorker({
    async runDue(handle) {
      for (const read of snapshots) {
        results.push((await handle({ definition: contract.rule, key: 'booking', triggeredAt: 10 }, read)).status);
      }
      return results.length;
    },
  }, { maxAgeMs: 5, now: () => 20 });
  assert.equal(await worker.runOnce(), 4);
  assert.deepEqual(results, ['unknown', 'unknown', 'violated', 'verified']);
});
