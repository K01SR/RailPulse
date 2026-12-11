# Sentinel SDK

Declare an expected outcome and evaluate it using records from your application. Sentinel distinguishes a missing outcome from an unverified data source and reports missing events separately from the outcome.

```ts
import { defineContract } from '@sentinel-lab/sdk';

const purchase = defineContract({
  name: 'purchase',
  trigger: 'payment.confirmed',
  expected: 'order.fulfilled',
  withinMs: 30_000,
  correlateBy: 'order_id',
});

const finding = purchase.evaluate({
  key: 'order-42',
  triggerAt: Date.now() - 31_000,
  outcome: 'missing',
  events: new Set(['payment.confirmed']),
});
// finding.status === 'violated'
```

Your integration supplies the correlation key, the trigger time in epoch milliseconds, authoritative outcome evidence, and the event names associated with that key. Persist these inputs and evaluate pending obligations on a recurring schedule. Use `outcome: 'unknown'` when your source is unavailable. A reported event does not by itself verify an outcome.
