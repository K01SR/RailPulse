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
