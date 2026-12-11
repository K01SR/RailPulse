import { context, propagation, SpanKind, SpanStatusCode, trace, logs, SeverityNumber } from '@opentelemetry/api';
import type { Attributes, Link } from '@opentelemetry/api';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';

export const service = process.env.SERVICE ?? 'booking';
const endpoint = process.env.OTLP_URL;
const sdk = endpoint ? new NodeSDK({
  resource: resourceFromAttributes({ 'service.name': service }),
  traceExporter: new OTLPTraceExporter({ url: endpoint + '/v1/traces' }),
  logRecordProcessors: [new BatchLogRecordProcessor({
    exporter: new OTLPLogExporter({ url: endpoint + '/v1/logs' }),
  })],
}) : null;
sdk?.start();
export const shutdownTelemetry = () => sdk?.shutdown();
const tracer = trace.getTracer('sentinel-lab');

export async function span<T>(
  name: string, attributes: Attributes, run: () => Promise<T>,
  options: { kind?: SpanKind; headers?: Record<string, unknown>; links?: Link[] } = {},
) {
  const parent = options.headers ? propagation.extract(context.active(), options.headers) : context.active();
  return tracer.startActiveSpan(name, { attributes, kind: options.kind, links: options.links }, parent, async current => {
    try {
      return await run();
    } catch (error) {
      current.recordException(error instanceof Error ? error : String(error));
      current.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      current.end();
    }
  });
}

export const traceId = () => trace.getActiveSpan()?.spanContext().traceId ?? '';
export const spanId = () => trace.getActiveSpan()?.spanContext().spanId ?? '';
export function report(name: string, bookingId: string, extra: Attributes = {}) {
  logs.getLogger('sentinel-lab').emit({
    body: name, severityNumber: SeverityNumber.INFO,
    attributes: { 'booking.id': bookingId, ...extra },
  });
}

export async function post(url: string, path: string, body: object) {
  return span('POST ' + path, { 'http.request.method': 'POST' }, async () => {
    const headers = { 'content-type': 'application/json' };
    propagation.inject(context.active(), headers);
    const response = await fetch(url + path, {
      method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(2500),
    });
    trace.getActiveSpan()?.setAttribute('http.response.status_code', response.status);
    if (response.status >= 500) trace.getActiveSpan()?.setStatus({ code: SpanStatusCode.ERROR });
    return response;
  }, { kind: SpanKind.CLIENT });
}
