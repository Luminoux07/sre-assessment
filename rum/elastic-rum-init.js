/**
 * rum/elastic-rum-init.js
 * Elastic APM RUM Agent initialisation for the Online Boutique frontend.
 *
 * Integration options:
 *   A) Add as <script> tag before </body> in the served HTML template
 *   B) Import as ES module in the frontend JS bundle (e.g. webpack entry)
 *
 * Place this file in: src/frontend/static/scripts/elastic-rum-init.js
 */

import { init as initApm } from '@elastic/apm-rum';

// ── Helper: resolve APM server URL ────────────────────────────────────────
// The APM server RUM endpoint must be reachable from the browser.
// In Kubernetes: expose the APM Server via a NodePort or Ingress rule.
const APM_SERVER_URL =
  window.__ELASTIC_APM_SERVER_URL__ ||   // Injected by Go template
  'http://localhost:8200';               // Fallback for local dev

const SERVICE_ENV =
  window.__ELASTIC_APM_ENV__ || 'assessment';

// ── Initialise the RUM agent ──────────────────────────────────────────────
const apm = initApm({
  // Required
  serviceName:  'frontend-browser',
  serverUrl:    APM_SERVER_URL,
  serviceVersion: '1.0.0',
  environment:  SERVICE_ENV,

  // Distributed tracing: propagate traceparent header to the same origin
  distributedTracingOrigins: [window.location.origin],

  // Capture every transaction (tail-sampler at gateway handles final rate)
  transactionSampleRate: 1.0,

  // Central config (optional: pull sampling config from APM Server)
  centralConfig: true,

  // Capture unhandled promise rejections as errors
  captureUnhandledRejections: true,

  // Page load: set route as transaction name
  pageLoadTransactionName: window.location.pathname,
});

// ── Session tracking ──────────────────────────────────────────────────────
function getOrCreateSessionId() {
  let sessionId = sessionStorage.getItem('apm_session_id');
  if (!sessionId) {
    sessionId = crypto.randomUUID
      ? crypto.randomUUID()
      : Math.random().toString(36).substr(2, 16);
    sessionStorage.setItem('apm_session_id', sessionId);
  }
  return sessionId;
}

// ── User agent classification ─────────────────────────────────────────────
function classifyUserAgent() {
  const ua = navigator.userAgent.toLowerCase();
  if (/mobile|android|iphone|ipad/.test(ua)) return 'mobile';
  if (/tablet/.test(ua)) return 'tablet';
  return 'desktop';
}

// ── Set custom labels on all transactions ─────────────────────────────────
apm.setCustomContext({
  page_route:     window.location.pathname,
  session_id:     getOrCreateSessionId(),
  device_type:    classifyUserAgent(),
  referrer:       document.referrer || 'direct',
  viewport_width: window.innerWidth,
});

apm.addLabels({
  app:        'online-boutique',
  team:       'platform-engineering',
  session_id: getOrCreateSessionId(),
});

// ── Instrument: Add to Cart button ────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  const addToCartBtns = document.querySelectorAll('[data-cy="add-to-cart"]');
  addToCartBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const transaction = apm.startTransaction('user-add-to-cart', 'user-interaction', {
        managed: true,
      });
      if (transaction) {
        transaction.addLabels({
          product_id: btn.dataset.productId || 'unknown',
          page_route:  window.location.pathname,
        });
        // Transaction ends when the subsequent XHR/fetch completes
        // (auto-instrumented by the RUM agent)
      }
    });
  });

  // ── Instrument: Checkout button ─────────────────────────────────────
  const checkoutBtn = document.querySelector('[data-cy="checkout-btn"]');
  if (checkoutBtn) {
    checkoutBtn.addEventListener('click', () => {
      const transaction = apm.startTransaction('user-checkout', 'user-interaction', {
        managed: true,
      });
      if (transaction) {
        transaction.addLabels({ page_route: window.location.pathname });
      }
    });
  }
});

// ── Core Web Vitals via web-vitals library ────────────────────────────────
// npm install web-vitals  (or load from CDN)
import { onLCP, onFID, onCLS, onTTFB, onFCP } from 'web-vitals';

function reportWebVital(name, value, rating) {
  apm.addLabels({
    [`cwv_${name.toLowerCase()}`]: Math.round(value),
    [`cwv_${name.toLowerCase()}_rating`]: rating,
  });
}

onLCP(({ name, value, rating }) => reportWebVital(name, value, rating));
onFID(({ name, value, rating }) => reportWebVital(name, value, rating));
onCLS(({ name, value, rating }) => reportWebVital(name, value, rating));
onTTFB(({ name, value, rating }) => reportWebVital(name, value, rating));
onFCP(({ name, value, rating }) => reportWebVital(name, value, rating));

export default apm;
