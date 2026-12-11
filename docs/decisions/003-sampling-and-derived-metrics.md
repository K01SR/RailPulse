# ADR 003 · Generate metrics before sampling traces

**Status** Accepted for v0.2.

## Context

Keeping every trace is convenient for a demo. At higher volumes, applications may want to keep fewer traces while preserving error, latency, and dependency signals.

## Decision

Branch incoming spans in the Collector. Generate service graphs and span metrics on the incoming branch. Tail-sample the storage branch based on Sentinel priority, errors, latency, and a healthy probability. Save business findings in the ledger and create a separately marked investigation trace for delayed violations.

## Alternatives and consequences

Head sampling would reduce traffic earlier but cannot inspect the complete trace for business and technical signals. Computing graphs from sampled spans would skew traffic counts. Collector-side tail sampling requires a decision buffer and can inspect only the spans it receives. A later investigation can identify the originating trace but cannot restore discarded spans.
