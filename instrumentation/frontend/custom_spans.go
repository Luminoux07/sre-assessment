// instrumentation/frontend/custom_spans.go
// Custom spans and business metrics for the Online Boutique frontend
// These additions should be merged into: src/frontend/handlers.go

package main

import (
	"context"
	"fmt"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/metric"
	semconv "go.opentelemetry.io/otel/semconv/v1.21.0"
)

var (
	tracer = otel.Tracer("frontend")
	meter  = otel.Meter("frontend")

	// Business metric: number of checkout flows initiated
	checkoutInitiatedCounter, _ = meter.Int64Counter(
		"frontend.checkout.initiated",
		metric.WithDescription("Total number of checkout flows initiated by users"),
		metric.WithUnit("{checkout}"),
	)

	// Business metric: cart view latency histogram
	cartViewDuration, _ = meter.Float64Histogram(
		"frontend.cart.view.duration",
		metric.WithDescription("Time taken to load and validate cart contents"),
		metric.WithUnit("ms"),
		metric.WithExplicitBucketBoundaries(10, 25, 50, 100, 250, 500, 1000),
	)

	// Business metric: product catalog requests
	catalogRequestCounter, _ = meter.Int64Counter(
		"frontend.catalog.requests",
		metric.WithDescription("Number of product catalog page loads"),
		metric.WithUnit("{request}"),
	)
)

// validateCartContents creates a custom span that validates cart state before checkout.
// Adds business context attributes visible in Kibana APM transaction metadata.
func validateCartContents(ctx context.Context, userID string, cart *Cart) (context.Context, error) {
	start := time.Now()
	ctx, span := tracer.Start(ctx, "validate-cart-contents")
	defer func() {
		elapsed := float64(time.Since(start).Milliseconds())
		cartViewDuration.Record(ctx, elapsed, metric.WithAttributes(
			attribute.String("user.id", userID),
		))
		span.End()
	}()

	span.SetAttributes(
		attribute.String("user.id", userID),
		attribute.Int("cart.item_count", len(cart.Items)),
		attribute.Bool("cart.is_empty", len(cart.Items) == 0),
	)

	if len(cart.Items) == 0 {
		err := fmt.Errorf("cart is empty for user %s", userID)
		span.RecordError(err)
		span.SetStatus(codes.Error, "empty cart")
		return ctx, err
	}

	// Annotate with total item quantity
	totalQty := 0
	for _, item := range cart.Items {
		totalQty += int(item.Quantity)
	}
	span.SetAttributes(attribute.Int("cart.total_quantity", totalQty))
	span.SetStatus(codes.Ok, "cart valid")
	return ctx, nil
}

// calculateShippingEstimate creates a custom span around shipping cost calculation.
func calculateShippingEstimate(ctx context.Context, address *Address, items []*CartItem) (context.Context, *Money, error) {
	ctx, span := tracer.Start(ctx, "calculate-shipping-cost")
	defer span.End()

	span.SetAttributes(
		attribute.String("shipping.country", address.Country),
		attribute.String("shipping.city", address.City),
		attribute.Int("shipping.item_count", len(items)),
	)

	// Call to shipping service happens within this span context,
	// so child gRPC spans will be linked automatically
	resp, err := pb.NewShippingServiceClient(shippingConn).GetQuote(ctx, &pb.GetQuoteRequest{
		Address: address,
		Items:   items,
	})
	if err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, err.Error())
		return ctx, nil, err
	}

	span.SetAttributes(
		attribute.Float64("shipping.cost_usd", moneyToFloat(resp.CostUsd)),
		attribute.String("shipping.currency", resp.CostUsd.CurrencyCode),
	)
	span.SetStatus(codes.Ok, "")
	return ctx, resp.CostUsd, nil
}

// instrumentCheckoutHandler wraps the existing checkout handler with OTel spans and metrics.
// Replace the checkoutHandler registration in main.go with this wrapped version.
func instrumentCheckoutHandler(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, span := tracer.Start(r.Context(), "checkout-flow",
			oteltrace.WithSpanKind(oteltrace.SpanKindServer),
		)
		defer span.End()

		sessionID := sessionID(r)
		span.SetAttributes(
			attribute.String("user.session_id", sessionID),
			attribute.String("http.method", r.Method),
			attribute.String("http.url", r.URL.String()),
			semconv.HTTPMethodKey.String(r.Method),
		)

		checkoutInitiatedCounter.Add(ctx, 1, metric.WithAttributes(
			attribute.String("currency", currentCurrency(r)),
		))

		// Pass enriched context to underlying handler
		next.ServeHTTP(w, r.WithContext(ctx))
	}
}
