// instrumentation/paymentservice/tracing.js
// OpenTelemetry SDK initialisation for paymentservice (Node.js)
// Usage: node -r ./tracing.js server.js
// OR set NODE_OPTIONS=--require=/app/tracing.js in the container

'use strict';

const { NodeSDK } = require('@opentelemetry/sdk-node');
const { getNodeAutoInstrumentations } = require('@opentelemetry/auto-instrumentations-node');
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-grpc');
const { OTLPMetricExporter } = require('@opentelemetry/exporter-metrics-otlp-grpc');
const { PeriodicExportingMetricReader } = require('@opentelemetry/sdk-metrics');
const { Resource } = require('@opentelemetry/resources');
const { SemanticResourceAttributes: SRA } = require('@opentelemetry/semantic-conventions');
const { W3CTraceContextPropagator } = require('@opentelemetry/core');
const { CompositePropagator, W3CBaggagePropagator } = require('@opentelemetry/core');

const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://otel-agent:4317';
const serviceName = process.env.OTEL_SERVICE_NAME || 'paymentservice';
const serviceVersion = process.env.APP_VERSION || '1.0.0';
const environment = process.env.ENV || 'assessment';

const traceExporter = new OTLPTraceExporter({
  url: otlpEndpoint,
  timeoutMillis: 10000,
});

const metricExporter = new OTLPMetricExporter({
  url: otlpEndpoint,
  timeoutMillis: 10000,
});

const sdk = new NodeSDK({
  resource: new Resource({
    [SRA.SERVICE_NAME]: serviceName,
    [SRA.SERVICE_VERSION]: serviceVersion,
    [SRA.DEPLOYMENT_ENVIRONMENT]: environment,
    'service.namespace': 'online-boutique',
  }),

  traceExporter,

  metricReader: new PeriodicExportingMetricReader({
    exporter: metricExporter,
    exportIntervalMillis: 30000,
  }),

  // Auto-instrument: gRPC, HTTP, Express, DNS
  instrumentations: [
    getNodeAutoInstrumentations({
      '@opentelemetry/instrumentation-grpc': {
        enabled: true,
        ignoreGrpcMethods: ['grpc.health.v1.Health/Check'],
      },
      '@opentelemetry/instrumentation-http': {
        enabled: true,
        ignoreIncomingRequestHook: (req) =>
          req.url?.includes('/health') || req.url?.includes('/metrics'),
      },
      '@opentelemetry/instrumentation-fs': {
        enabled: false, // Too noisy for this service
      },
    }),
  ],

  textMapPropagator: new CompositePropagator({
    propagators: [
      new W3CTraceContextPropagator(),
      new W3CBaggagePropagator(),
    ],
  }),
});

sdk.start();
console.log(`[OTel] SDK started — service=${serviceName} endpoint=${otlpEndpoint}`);

process.on('SIGTERM', async () => {
  try {
    await sdk.shutdown();
    console.log('[OTel] SDK shutdown complete.');
  } catch (err) {
    console.error('[OTel] SDK shutdown error:', err);
  } finally {
    process.exit(0);
  }
});
