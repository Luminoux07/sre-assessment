#!/usr/bin/env bash
# scripts/generate-traffic.sh
# Generates a realistic browse → add-to-cart → checkout flow against the Online Boutique.
# Used to populate Kibana APM traces for Section 1.3 validation.

set -euo pipefail

# ── Config ─────────────────────────────────────────────────────────────────
NAMESPACE="${NAMESPACE:-default}"
ITERATIONS="${ITERATIONS:-20}"
SLEEP_BETWEEN="${SLEEP_BETWEEN:-2}"

# Resolve frontend URL
if kubectl get svc frontend-external -n "$NAMESPACE" &>/dev/null; then
  EXTERNAL_IP=$(kubectl get svc frontend-external -n "$NAMESPACE" \
    -o jsonpath='{.status.loadBalancer.ingress[0].ip}' 2>/dev/null || echo "")
  if [[ -z "$EXTERNAL_IP" ]]; then
    EXTERNAL_IP=$(kubectl get svc frontend-external -n "$NAMESPACE" \
      -o jsonpath='{.status.loadBalancer.ingress[0].hostname}' 2>/dev/null || echo "")
  fi
fi

# Fallback: port-forward
if [[ -z "${EXTERNAL_IP:-}" ]]; then
  echo "[INFO] No external IP found — using port-forward on localhost:8080"
  kubectl port-forward svc/frontend -n "$NAMESPACE" 8080:80 &>/dev/null &
  PF_PID=$!
  trap "kill $PF_PID 2>/dev/null || true" EXIT
  sleep 2
  FRONTEND_URL="http://localhost:8080"
else
  FRONTEND_URL="http://${EXTERNAL_IP}"
fi

echo "=== Online Boutique Traffic Generator ==="
echo "Target: ${FRONTEND_URL}"
echo "Iterations: ${ITERATIONS}"
echo ""

# Product IDs from Google Online Boutique (static catalog)
PRODUCT_IDS=(
  "OLJCESPC7Z"
  "66VCHSJNUP"
  "1YMWWN1N4O"
  "L9ECAV7KIM"
  "2ZYFJ3GM2N"
  "0PUK6V6EV0"
  "LS4PSXUNUM"
  "9SIQT8TOJO"
  "6E92ZMYYFZ"
)

SUCCESS=0
FAIL=0

for i in $(seq 1 "$ITERATIONS"); do
  echo -n "Flow ${i}/${ITERATIONS} ... "

  # Pick a random product
  PRODUCT_ID="${PRODUCT_IDS[$((RANDOM % ${#PRODUCT_IDS[@]}))]}"

  # Step 1: Browse homepage
  HTTP_STATUS=$(curl -s -o /dev/null -w "%{http_code}" \
    -H "traceparent: 00-$(openssl rand -hex 16)-$(openssl rand -hex 8)-01" \
    "${FRONTEND_URL}/" || echo "000")

  if [[ "$HTTP_STATUS" != "200" ]]; then
    echo "FAIL (homepage: $HTTP_STATUS)"
    ((FAIL++)) || true
    sleep "$SLEEP_BETWEEN"
    continue
  fi

  # Step 2: View product
  curl -s -o /dev/null \
    "${FRONTEND_URL}/product/${PRODUCT_ID}" || true

  # Step 3: Add to cart
  curl -s -o /dev/null -X POST \
    "${FRONTEND_URL}/cart" \
    -d "product_id=${PRODUCT_ID}&quantity=1" || true

  # Step 4: View cart
  curl -s -o /dev/null "${FRONTEND_URL}/cart" || true

  # Step 5: Checkout (with realistic form data)
  HTTP_STATUS=$(curl -s -o /dev/null -w "%{http_code}" \
    -X POST "${FRONTEND_URL}/checkout" \
    --data-urlencode "email=testuser${i}@example.com" \
    --data-urlencode "street_address=123 Main Street" \
    --data-urlencode "zip_code=10001" \
    --data-urlencode "city=New York" \
    --data-urlencode "state=NY" \
    --data-urlencode "country=United States" \
    --data-urlencode "credit_card_number=4432-8015-6152-0454" \
    --data-urlencode "credit_card_expiration_month=1" \
    --data-urlencode "credit_card_expiration_year=2030" \
    --data-urlencode "credit_card_cvv=672" || echo "000")

  if [[ "$HTTP_STATUS" == "200" || "$HTTP_STATUS" == "302" ]]; then
    echo "OK (product=$PRODUCT_ID, checkout=$HTTP_STATUS)"
    ((SUCCESS++)) || true
  else
    echo "FAIL (checkout status=$HTTP_STATUS)"
    ((FAIL++)) || true
  fi

  # Step 6: Trigger an intentional failure (every 5th iteration)
  if (( i % 5 == 0 )); then
    echo -n "  [Intentional failure] ... "
    curl -s -o /dev/null -X POST "${FRONTEND_URL}/checkout" \
      --data-urlencode "email=fail@test.com" \
      --data-urlencode "credit_card_number=0000-0000-0000-0000" \
      --data-urlencode "credit_card_expiration_month=1" \
      --data-urlencode "credit_card_expiration_year=2020" \
      --data-urlencode "credit_card_cvv=000" || true
    echo "sent (expect error span in Kibana APM)"
  fi

  sleep "$SLEEP_BETWEEN"
done

echo ""
echo "=== Results: ${SUCCESS} successful, ${FAIL} failed ==="
echo "Check traces in: Kibana > Observability > APM > Traces"
