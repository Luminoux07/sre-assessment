// instrumentation/paymentservice/charge.instrumented.js
// Custom spans, error recording, and business metrics for paymentservice
// Merge this logic into: src/paymentservice/charge.js

'use strict';

const { trace, metrics, SpanStatusCode, SpanKind } = require('@opentelemetry/api');

const tracer = trace.getTracer('paymentservice', '1.0.0');
const meter = metrics.getMeter('paymentservice', '1.0.0');

// ── Business Metrics ───────────────────────────────────────────────────────

// Counter: total payment attempts
const paymentAttemptsCounter = meter.createCounter('payment.attempts', {
  description: 'Total number of payment charge attempts',
  unit: '{attempt}',
});

// Counter: payment failures by reason
const paymentFailuresCounter = meter.createCounter('payment.failures', {
  description: 'Total payment failures broken down by failure reason',
  unit: '{failure}',
});

// Histogram: payment processing latency
const paymentDurationHistogram = meter.createHistogram('payment.processing.duration', {
  description: 'Time taken to process a payment charge end-to-end',
  unit: 'ms',
  advice: {
    explicitBucketBoundaries: [10, 50, 100, 250, 500, 1000, 2500, 5000],
  },
});

// Histogram: order amount distribution
const orderAmountHistogram = meter.createHistogram('payment.order.amount_usd', {
  description: 'Distribution of order amounts processed by the payment service',
  unit: 'USD',
  advice: {
    explicitBucketBoundaries: [1, 5, 10, 25, 50, 100, 250, 500, 1000],
  },
});

// ── Instrumented charge function ───────────────────────────────────────────

/**
 * charge processes a payment request with full OTel instrumentation.
 * Wraps the existing charge logic with:
 *   1. A parent span capturing the full payment flow
 *   2. A child span for card validation
 *   3. Error recording with exception details
 *   4. Business metric recording
 */
async function charge(request) {
  const startTime = Date.now();

  const span = tracer.startSpan('charge-payment', {
    kind: SpanKind.SERVER,
    attributes: {
      'payment.currency': request.amount?.currencyCode ?? 'UNKNOWN',
      'payment.amount_units': request.amount?.units ?? 0,
      'payment.method': request.creditCard ? 'credit_card' : 'unknown',
    },
  });

  const ctx = trace.setSpan(require('@opentelemetry/api').context.active(), span);

  paymentAttemptsCounter.add(1, {
    'payment.currency': request.amount?.currencyCode ?? 'UNKNOWN',
  });

  try {
    // ── Span: Validate payment details ────────────────────────────────
    const validated = await trace.getTracer('paymentservice').startActiveSpan(
      'validate-payment-details',
      { context: ctx },
      async (validationSpan) => {
        try {
          const cardNumber = request.creditCard?.creditCardNumber ?? '';
          const expYear = request.creditCard?.creditCardExpirationYear ?? 0;
          const expMonth = request.creditCard?.creditCardExpirationMonth ?? 0;
          const cvv = request.creditCard?.creditCardCvv ?? 0;

          validationSpan.setAttributes({
            'payment.card_last_four': cardNumber.slice(-4),
            'payment.card_expiry_year': expYear,
            'payment.card_expiry_month': expMonth,
            'payment.cvv_provided': cvv > 0,
          });

          validateCreditCard({ cardNumber, expYear, expMonth, cvv });

          validationSpan.setStatus({ code: SpanStatusCode.OK });
          validationSpan.end();
          return true;
        } catch (err) {
          validationSpan.recordException(err);
          validationSpan.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
          validationSpan.end();
          throw err;
        }
      }
    );

    // ── Span: Process charge ──────────────────────────────────────────
    const transactionId = await trace.getTracer('paymentservice').startActiveSpan(
      'process-charge',
      { context: ctx },
      async (processSpan) => {
        try {
          // Simulate payment processor call
          const txnId = generateTransactionId();
          processSpan.setAttributes({
            'payment.transaction_id': txnId,
            'payment.processor': 'mock-processor',
          });

          const amountUSD = (request.amount?.units ?? 0) + (request.amount?.nanos ?? 0) / 1e9;
          orderAmountHistogram.record(amountUSD, {
            'payment.currency': request.amount?.currencyCode ?? 'UNKNOWN',
          });

          processSpan.setStatus({ code: SpanStatusCode.OK });
          processSpan.end();
          return txnId;
        } catch (err) {
          processSpan.recordException(err);
          processSpan.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
          processSpan.end();
          throw err;
        }
      }
    );

    const duration = Date.now() - startTime;
    paymentDurationHistogram.record(duration, {
      'payment.currency': request.amount?.currencyCode ?? 'UNKNOWN',
      'payment.status': 'success',
    });

    span.setAttributes({ 'payment.transaction_id': transactionId });
    span.setStatus({ code: SpanStatusCode.OK });
    span.end();

    return { transactionId };

  } catch (err) {
    const duration = Date.now() - startTime;

    paymentFailuresCounter.add(1, {
      'payment.failure_reason': err.code ?? 'UNKNOWN',
      'payment.currency': request.amount?.currencyCode ?? 'UNKNOWN',
    });

    paymentDurationHistogram.record(duration, {
      'payment.currency': request.amount?.currencyCode ?? 'UNKNOWN',
      'payment.status': 'failure',
    });

    span.recordException(err, {
      'exception.escaped': true,
    });
    span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
    span.end();

    throw err;
  }
}

// ── Card validation ────────────────────────────────────────────────────────
function validateCreditCard({ cardNumber, expYear, expMonth, cvv }) {
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;

  if (!cardNumber || cardNumber.length < 13) {
    const err = new Error('Invalid credit card number');
    err.code = 'INVALID_CARD_NUMBER';
    throw err;
  }
  if (expYear < currentYear || (expYear === currentYear && expMonth < currentMonth)) {
    const err = new Error('Credit card has expired');
    err.code = 'EXPIRED_CARD';
    throw err;
  }
  if (!cvv || cvv.toString().length < 3) {
    const err = new Error('Invalid CVV');
    err.code = 'INVALID_CVV';
    throw err;
  }
}

function generateTransactionId() {
  return `txn-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}

module.exports = { charge };
