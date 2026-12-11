export interface ContractDefinition {
  name: string;
  trigger: string;
  expected: string;
  withinMs: number;
  correlateBy: string;
}

export interface TransactionEvidence {
  key: string;
  triggerAt: number | null;
  outcome: 'verified' | 'missing' | 'unknown';
  events: ReadonlySet<string>;
}

export function defineContract(definition: ContractDefinition) {
  if (!Number.isFinite(definition.withinMs) || definition.withinMs <= 0) {
    throw new RangeError('The contract deadline must be positive');
  }
  const rule = Object.freeze({ ...definition });
  return {
    rule,
    evaluate(evidence: TransactionEvidence, now = Date.now()): ContractFinding {
      const deadline = evidence.triggerAt === null ? null : evidence.triggerAt + rule.withinMs;
      const status = deadline === null ? 'inactive'
        : evidence.outcome === 'unknown' ? 'unknown'
        : evidence.outcome === 'verified' ? 'verified'
        : now >= deadline ? 'violated' : 'pending';
      const missingEvents = status === 'inactive' ? [] : [
        ...(!evidence.events.has(rule.trigger) ? [rule.trigger] : []),
        ...((status === 'verified' || status === 'violated') && !evidence.events.has(rule.expected)
          ? [rule.expected] : []),
      ];
      return { key: evidence.key, status, deadline, missingEvents };
    },
  };
}

export interface ContractWork {
  definition: ContractDefinition;
  key: string;
  triggeredAt: number;
}

export interface EvidenceSnapshot {
  observedAt: number;
  outcome: TransactionEvidence['outcome'];
  outcomeAt?: number;
  events: ReadonlySet<string>;
}

export interface ContractFinding {
  key: string;
  status: 'inactive' | 'unknown' | 'verified' | 'violated' | 'pending';
  deadline: number | null;
  missingEvents: string[];
}

export interface AssuranceAdapter {
  /** Schedule a retry when the callback returns pending or unknown. Commit findings atomically with completion. */
  runDue(handle: (work: ContractWork, read: () => Promise<EvidenceSnapshot>) => Promise<ContractFinding>): Promise<number>;
}

/** The adapter owns persistence, locking, and retry scheduling. */
export function createWorker(adapter: AssuranceAdapter, options: { maxAgeMs: number; now?: () => number }) {
  if (!Number.isFinite(options.maxAgeMs) || options.maxAgeMs <= 0) throw new RangeError('Evidence max age must be positive');
  const now = options.now ?? Date.now;
  return {
    runOnce: () => adapter.runDue(async (work, read) => {
      const rule = defineContract(work.definition);
      let snapshot: EvidenceSnapshot;
      try {
        snapshot = await read();
      } catch {
        snapshot = { outcome: 'unknown', observedAt: now(), events: new Set() };
      }
      const checkedAt = now();
      const stale = !Number.isFinite(snapshot.observedAt) || checkedAt - snapshot.observedAt > options.maxAgeMs;
      const finding = rule.evaluate({
        key: work.key,
        triggerAt: work.triggeredAt,
        outcome: stale ? 'unknown' : snapshot.outcome,
        events: snapshot.events,
      }, checkedAt);
      if (finding.status === 'verified' && snapshot.outcomeAt !== undefined
          && snapshot.outcomeAt > work.triggeredAt + rule.rule.withinMs) {
        return { ...finding, status: 'violated' };
      }
      return finding;
    }),
  };
}
