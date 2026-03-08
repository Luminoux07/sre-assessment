# MTN SRE Practical Assessment — Submission
**Candidate Submission | Elastic Stack + OpenTelemetry | March 2026**

---

## Repository Structure

```
sre-assessment/
├── otel-collector/                    # OTel Collector Helm values
│   ├── values-agent.yaml              # DaemonSet (node-level) collector
│   ├── values-gateway.yaml            # Gateway (central aggregation + tail sampling)
│   └── sampling-policy.yaml          # Sampling policy rationale & tuning guide
├── instrumentation/                   # Per-service OTel instrumentation
│   ├── frontend/                      # Go — HTTP tracing, custom spans, metrics
│   │   ├── tracing.go                 # SDK init (TracerProvider + MeterProvider)
│   │   ├── custom_spans.go            # Custom spans: validate-cart, calculate-shipping
│   │   └── deployment-patch.yaml      # Kubernetes env var injection
│   ├── cartservice/                   # C# .NET — Redis tracing, custom counters
│   │   ├── Program.cs                 # OTel SDK wiring (traces + metrics)
│   │   └── CartService.Instrumentation.cs  # Custom spans + business metrics
│   └── paymentservice/               # Node.js — auto-instrumentation + custom spans
│       ├── tracing.js                 # SDK bootstrap (require before app)
│       ├── charge.instrumented.js     # Custom spans + payment metrics
│       └── deployment-patch.yaml      # NODE_OPTIONS env var injection
├── rum/                               # Browser Real User Monitoring
│   ├── elastic-rum-init.js            # RUM agent init, CWV capture, interaction tracing
│   └── apm-server-rum-patch.yaml      # APM Server CORS + RUM config
├── dashboards/                        # Kibana Saved Objects (NDJSON)
│   ├── service-health.ndjson          # Dashboard 1: RED metrics, Apdex, error trends
│   ├── rum-performance.ndjson         # Dashboard 2: Core Web Vitals, page perf, errors
│   └── business-transactions.ndjson   # Dashboard 3: Funnel, revenue latency, cart abandon
├── infrastructure/                    # Infrastructure monitoring configs
│   ├── elastic-agent-policies/
│   │   └── fleet-agent-policy.yaml    # Fleet-managed agent DaemonSet + secrets
│   ├── postgres-integration/
│   │   └── postgresql-integration.yaml
│   ├── redis-integration/
│   │   └── redis-integration.yaml
│   ├── nginx-integration/
│   │   └── nginx-integration.yaml     # + JSON access log ConfigMap
│   └── alerting-rules/
│       └── alerting-rules.ndjson      # 9 Kibana alerting rules (all sections)
├── scripts/
│   └── generate-traffic.sh            # End-to-end checkout flow traffic generator
├── docs/
│   └── DECISIONS.md                   # 6 Architectural Decision Records (ADRs)
└── README.md                          # This file
```

---

## Prerequisites

| Tool | Version | Purpose |
|------|---------|---------|
| kubectl | ≥1.28 | Kubernetes cluster management |
| helm | ≥3.12 | Chart deployment |
| git | any | Version control |
| curl | any | Traffic generation |

**Cluster:** Kubernetes ≥1.28 with ≥2 nodes (minikube, GKE)

---

## Setup Guide

### Step 1: Start a 2-Node Cluster

```bash

# Used an existing GKE cluster with ≥2 nodes
kubectl get nodes   # Confirm 2+ nodes are Ready
```

### Step 2: Deploy the Online Boutique

```bash
git clone https://github.com/GoogleCloudPlatform/microservices-demo.git
cd microservices-demo
kubectl apply -f ./release/kubernetes-manifests.yaml
kubectl rollout status deployment/frontend
```

### Step 3: Deploy Elastic Stack

```bash
helm repo add elastic https://helm.elastic.co && helm repo update

# Elasticsearch
helm install elasticsearch elastic/elasticsearch \
  --set replicas=1 \
  --set minimumMasterNodes=1 \
  --set resources.requests.memory=2Gi \
  --set resources.limits.memory=4Gi

# Kibana
helm install kibana elastic/kibana \
  --set elasticsearchHosts=http://elasticsearch-master:9200

# APM Server
helm install apm-server elastic/apm-server \
  --set apmConfig."apm-server\.yml"."apm-server\.host"="0.0.0.0:8200" \
  --set apmConfig."apm-server\.yml"."output\.elasticsearch\.hosts[0]"="elasticsearch-master:9200"

# Fleet Server (for infra monitoring)
helm install fleet-server elastic/elastic-agent \
  --set fleet.enabled=true \
  --set kibana.host=http://kibana-kibana:5601
```

### Step 4: Create Kubernetes Secrets

```bash
# Replace placeholder values with your actual credentials
kubectl create secret generic elastic-apm-secret \
  --from-literal=secret-token=b7e3c1f9c9a3e5e7e9a41a1fdb3b6b98e1c5b1f4a8cbe3f4c2d9a6a4e8f7c1d2 \
  --from-literal=server-url=http://apm-server-apm-http.default.svc.cluster.local:8200

kubectl create secret generic elastic-credentials \
  --from-literal=username=elastic \
  --from-literal=password=elasticpa$$W0rd

kubectl create secret generic elastic-fleet-secret \
  --from-literal=enrollment-token=9e6a7b5f4c1d2e3f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0
```

### Step 5: Deploy OTel Collectors

```bash
helm repo add open-telemetry https://open-telemetry.github.io/opentelemetry-helm-charts
helm repo update

# Agent DaemonSet (one per node)
helm install otel-agent open-telemetry/opentelemetry-collector \
  -f otel-collector/values-agent.yaml

# Gateway Deployment (central aggregation)
helm install otel-collector-gateway open-telemetry/opentelemetry-collector \
  -f otel-collector/values-gateway.yaml

# Verify both are running
kubectl get pods | grep otel
```

### Step 6: Apply Service Instrumentation Patches

```bash
# Frontend (Go)
kubectl patch deployment frontend \
  --patch-file instrumentation/frontend/deployment-patch.yaml

# CartService (C#)
kubectl patch deployment cartservice \
  --patch-file instrumentation/cartservice/deployment-patch.yaml 2>/dev/null || \
  kubectl set env deployment/cartservice \
    OTEL_EXPORTER_OTLP_ENDPOINT="$(kubectl get nodes -o jsonpath='{.items[0].status.addresses[0].address}'):4317" \
    OTEL_SERVICE_NAME=cartservice

# PaymentService (Node.js)
kubectl patch deployment paymentservice \
  --patch-file instrumentation/paymentservice/deployment-patch.yaml
```

### Step 7: Enable RUM on the Frontend

```bash
# Update APM Server to enable RUM + CORS
helm upgrade apm-server elastic/apm-server \
  -f rum/apm-server-rum-patch.yaml

# Add the RUM init script to the frontend HTML template

```

### Step 8: Deploy Elastic Agent for Infrastructure Monitoring

```bash
helm install elastic-agent elastic/elastic-agent \
  -f infrastructure/elastic-agent-policies/fleet-agent-policy.yaml

# Then in Kibana UI:
# Fleet > Agent Policies > Default Policy > Add Integration
# Add: System, PostgreSQL, Redis, NGINX
```

### Step 9: Import Kibana Dashboards & Alert Rules

```bash
# Port-forward Kibana
kubectl port-forward svc/kibana-kibana 5601:5601 &

# Import dashboards
for f in dashboards/*.ndjson; do
  curl -s -X POST "http://localhost:5601/api/saved_objects/_import?overwrite=true" \
    -H "kbn-xsrf: true" \
    -F "file=@${f}"
  echo " → Imported: $f"
done

# Import alerting rules
curl -s -X POST "http://localhost:5601/api/saved_objects/_import?overwrite=true" \
  -H "kbn-xsrf: true" \
  -F "file=@infrastructure/alerting-rules/alerting-rules.ndjson"
echo " → Imported alert rules"
```

### Step 10: Generate Traffic and Validate Traces

```bash
chmod +x scripts/generate-traffic.sh
./scripts/generate-traffic.sh

# Then validate in Kibana:
# - APM > Services — all 3 instrumented services visible
# - APM > Traces — full checkout waterfall with 3+ service hops
# - APM > Service Map — connected dependency graph
# - Observability > User Experience — Core Web Vitals populated
# - Observability > Infrastructure > Inventory — both nodes visible
```

---

## Validation Checklist

### Section 1: OpenTelemetry (40%)
- [ ] OTel Agent DaemonSet running on all nodes (`kubectl get pods -l app=otel-agent`)
- [ ] OTel Gateway Deployment running (`kubectl get pods -l app=otel-collector-gateway`)
- [ ] Services visible in Kibana → APM → Services: `frontend`, `cartservice`, `paymentservice`
- [ ] Distributed trace waterfall visible with 3+ service hops
- [ ] Service Map shows inter-service connections
- [ ] Custom spans visible in APM transaction details (validate-cart-contents, charge-payment)
- [ ] Custom metrics queryable in Metrics Explorer (`cart.items_added`, `payment.attempts`)
- [ ] Error spans with stack traces visible in APM → Errors

### Section 2: RUM & Dashboards (30%)
- [ ] Kibana → Observability → User Experience → Core Web Vitals panels populated
- [ ] Browser page-load span visible as root of a trace in APM → Traces
- [ ] All 3 dashboards importable from NDJSON and display data
- [ ] Dashboard controls (time range, service filter) functional

### Section 3: Infrastructure (30%)
- [ ] Both cluster nodes visible in Kibana → Infrastructure → Inventory → Hosts
- [ ] PostgreSQL and Redis dashboards populated with live metrics
- [ ] NGINX metrics visible in Metrics Explorer
- [ ] All 9 alerting rules imported and enabled in Kibana → Rules

---

## Architectural Decisions

See [`docs/DECISIONS.md`](docs/DECISIONS.md) for the full ADR log covering:

1. Tail-based sampling at gateway (not agent)
2. Service selection rationale (frontend/cartservice/paymentservice)
3. Elastic RUM Agent over OTel Web SDK
4. Fleet-managed Agent over standalone Beats
5. Gateway + DaemonSet topology
6. NGINX metrics via OTel Prometheus receiver

---


