import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createWorker, defineContract } from '@sentinel-lab/sdk';

const contract = defineContract({
  name: 'order-fulfilment', trigger: 'invoice.paid', expected: 'parcel.dispatched',
  correlateBy: 'order_id', withinMs: 1000,
});
const db = new DatabaseSync(process.argv[2] ?? ':memory:');
db.exec(`
  CREATE TABLE IF NOT EXISTS invoices (id TEXT PRIMARY KEY, paid_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS dispatches (id TEXT PRIMARY KEY, sent_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS checks (id TEXT PRIMARY KEY, result TEXT);
`);
const now = Date.now();
const runId = crypto.randomUUID();
const normal = runId + '-normal';
const missing = runId + '-missing';
const invoice = db.prepare('INSERT INTO invoices VALUES (?,?)');
db.exec('BEGIN');
for (const orderId of [normal, missing]) {
  invoice.run(orderId, now - 2000);
  db.prepare('INSERT INTO checks VALUES (?,NULL)').run(orderId);
}
db.prepare('INSERT INTO dispatches VALUES (?,?)').run(normal, now - 1500);
db.exec('COMMIT');

const worker = createWorker({
  async runDue(check) {
    const jobs = db.prepare(`
      SELECT c.id, i.paid_at FROM checks c JOIN invoices i USING (id)
      WHERE c.result IS NULL OR c.result IN ('unknown','pending')
    `).all();
    for (const job of jobs) {
      const finding = await check({ definition: contract.rule, key: job.id, triggeredAt: job.paid_at }, async () => {
        const dispatch = db.prepare('SELECT sent_at FROM dispatches WHERE id=?').get(job.id);
        return {
          observedAt: Date.now(), outcome: dispatch ? 'verified' : 'missing',
          outcomeAt: dispatch?.sent_at, events: new Set(dispatch ? ['invoice.paid','parcel.dispatched'] : ['invoice.paid']),
        };
      });
      db.prepare('UPDATE checks SET result=? WHERE id=?').run(finding.status, job.id);
    }
    return jobs.length;
  },
}, { maxAgeMs: 1000 });

await worker.runOnce();
const result = db.prepare('SELECT result FROM checks WHERE id=?');
assert.equal(result.get(normal).result, 'verified');
assert.equal(result.get(missing).result, 'violated');
console.log(JSON.stringify({ contract: contract.rule.name, paidAndDispatched: 'verified', paidWithoutDispatch: 'violated' }, null, 2));
db.close();
