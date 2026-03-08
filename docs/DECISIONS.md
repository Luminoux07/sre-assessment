# Architectural Decision Log (DECISIONS.md)
# MTN SRE Practical Assessment — Online Boutique Observability Stack

---

## ADR-001: Tail-Based Sampling at Gateway, Not at Agent Level

**Status:** Accepted  
**Date:** 2026-03-08

**Context:**  
The assessment requires tail-based sampling. Sampling can be applied at the Agent DaemonSet or at the central Gateway Deployment.

**Decision:**  
Apply the `tail_sampling` processor exclusively at the Gateway Deployment.

**Rationale:**  
- Agents do not have visibility into the complete trace. A head-based decision at the agent would drop an error span before we know the overall trace outcome.
- The gateway buffers all spans for a trace for `decision_wait: 10s`, assembles the full trace, then evaluates the policy.
- This guarantees 100% retention of error traces and latency outliers regardless of where in the service graph they originate.

**Trade-offs:**  
- Gateway requires more memory (`limit_mib: 800`) due to trace buffering.
- Agents forward 100% of spans to the gateway, increasing intra-cluster network traffic.
- If the gateway crashes, in-flight traces in the buffer are lost (acceptable; we do not sacrifice correctness for availability here).

**Alternatives Considered:**  
- Head-based sampling at agent: simpler, lower memory, but drops important traces.
- Probabilistic-only sampling: too blunt; would drop error traces proportionally.

---

## ADR-002: Instrumented Service Selection (frontend, cartservice, paymentservice)

**Status:** Accepted  
**Date:** 2026-03-08

**Context:**  
The assessment requires instrumenting 3 services in 3 different languages. The Online Boutique has 11 services across Go, Python, C#, Node.js, Java, Ruby, C++.

**Decision:**  
Instrument frontend (Go), cartservice (C# .NET), and paymentservice (Node.js).

**Rationale:**  
- These three services form the critical revenue path (browse → cart → pay). 100% trace coverage of this path directly supports SLO tracking.
- Go, C#, and Node.js have the most mature OTel SDKs with the broadest auto-instrumentation coverage.
- The services span all three transport types in the application: HTTP (frontend), gRPC+Redis (cartservice), gRPC (paymentservice), demonstrating context propagation across heterogeneous transports.

**Trade-offs:**  
- Python (recommendationservice) has simpler instrumentation via `opentelemetry-instrument` CLI but was deprioritised because it is not on the critical checkout path.
- C++ (currencyservice) requires manual SDK usage with no auto-instrumentation — higher effort for lower business value in this assessment.

---

## ADR-003: Elastic APM RUM Agent over OTel Web SDK

**Status:** Accepted  
**Date:** 2026-03-08

**Context:**  
Browser-side observability can be implemented with either the Elastic APM RUM Agent (`@elastic/apm-rum`) or the OpenTelemetry Web SDK (`@opentelemetry/sdk-trace-web`) exporting to APM Server.

**Decision:**  
Use the Elastic APM RUM Agent.

**Rationale:**  
- Provides out-of-the-box integration with the Kibana **User Experience** dashboard including Core Web Vitals panels — no custom dashboard required.
- Native `distributedTracingOrigins` config injects the W3C `traceparent` header into all fetch/XHR calls, seamlessly correlating browser spans with backend APM traces.
- The OTel Web SDK is still maturing for browser environments; CORS handling and RUM-specific fields (transaction marks, page-load phases) require additional configuration.

**Trade-offs:**  
- Elastic RUM Agent is vendor-specific. Migrating to a different backend would require replacing it.
- OTel Web SDK would be more portable but requires manual Core Web Vitals instrumentation.

---

## ADR-004: Fleet-Managed Elastic Agent over Standalone Beats

**Status:** Accepted  
**Date:** 2026-03-08

**Context:**  
Infrastructure monitoring can be implemented with Fleet-managed Elastic Agents or standalone Metricbeat/Filebeat deployments.

**Decision:**  
Use Fleet-managed Elastic Agents for all infrastructure monitoring (System, PostgreSQL, Redis, NGINX integrations).

**Rationale:**  
- Centralised policy management: all integration config is managed in Kibana Fleet UI and pushed to agents automatically. No per-node YAML editing.
- Integration updates (e.g., new metric fields) are deployed via policy update without restarting agents.
- Out-of-the-box Kibana dashboards are activated automatically when integrations are installed.
- Single binary (`elastic-agent`) replaces Metricbeat, Filebeat, Heartbeat, and Auditbeat.

**Trade-offs:**  
- Requires Fleet Server to be running (additional component).
- Less transparent than Beats YAML files for debugging; must use Kibana UI to inspect policies.
- In air-gapped environments, Fleet requires additional setup for offline package storage.

**Alternatives Considered:**  
- Standalone Beats: simpler offline deployment, fully declarative YAML — but no centralised management and requires rebuilding configs for every integration change.

---

## ADR-005: OTel Collector Topology (Gateway + DaemonSet Agent)

**Status:** Accepted  
**Date:** 2026-03-08

**Context:**  
The assessment requires a Gateway + Agent topology. The Gateway can be deployed as a Deployment or StatefulSet.

**Decision:**  
Gateway as a single-replica Deployment; Agents as a DaemonSet.

**Rationale:**  
- DaemonSet agents minimise network hops: each pod sends OTLP to the agent on its own node (via `status.hostIP`), avoiding cross-node traffic for high-cardinality span streams.
- Agents apply `k8sattributes` enrichment using the Kubernetes API, adding pod/namespace/deployment metadata to every span before forwarding to the gateway.
- The Gateway applies `tail_sampling`, `batch`, and OTLP export — compute-intensive operations separated from the latency-sensitive agent path.

**Trade-offs:**  
- Single gateway replica is a potential SPOF. In production, scale to 2+ replicas with a load balancer. Acceptable for this assessment environment.
- DaemonSet overhead: one agent pod per node. On a 2-node cluster, this is negligible.

---

## ADR-006: NGINX Metrics via OTel Prometheus Receiver (not Elastic Agent NGINX module)

**Status:** Accepted  
**Date:** 2026-03-08

**Context:**  
NGINX Ingress Controller exposes a Prometheus `/metrics` endpoint with rich request/latency/upstream metrics. This can be scraped by the OTel Collector or by the Elastic Agent NGINX integration.

**Decision:**  
Scrape NGINX metrics using the OTel Collector's `prometheus` receiver at the Gateway, alongside the Elastic Agent NGINX integration for log parsing.

**Rationale:**  
- The NGINX Ingress Controller Prometheus endpoint exposes `nginx_ingress_controller_request_duration_seconds` histograms — far richer than the `stub_status` counters available via the Elastic Agent NGINX module.
- Using OTel to scrape Prometheus metrics ensures they flow through the same pipeline as application metrics (OTLP → APM Server → `metrics-*` indices), enabling correlated dashboards.
- The Elastic Agent NGINX integration is still used for access log and error log collection, where its structured parsing pipeline is superior.

**Trade-offs:**  
- Requires maintaining Prometheus scrape config in the OTel Collector values file.
- Metrics field names differ between OTel-scraped Prometheus metrics and Elastic Agent metrics — dashboards must reference the correct field paths.
