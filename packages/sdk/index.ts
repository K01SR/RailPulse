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
    evaluate(evidence: TransactionEvidence, now = Date.now()) {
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
