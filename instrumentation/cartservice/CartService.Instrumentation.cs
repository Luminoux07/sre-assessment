// instrumentation/cartservice/CartService.Instrumentation.cs
// Custom spans and business metrics for cartservice
// Merge into: src/cartservice/src/services/CartService.cs

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Diagnostics.Metrics;
using System.Threading.Tasks;
using Grpc.Core;
using Microsoft.Extensions.Logging;

namespace cartservice.services
{
    public partial class CartService
    {
        // ── Instrumentation singletons ─────────────────────────────────────
        private static readonly ActivitySource _tracer = new("cartservice.custom");
        private static readonly Meter _meter = new("cartservice.metrics");

        // Business metric: items added to cart (counter)
        private static readonly Counter<long> _itemsAddedCounter = _meter.CreateCounter<long>(
            "cart.items_added",
            unit: "{item}",
            description: "Total number of items added to carts across all users"
        );

        // Business metric: items removed from cart (counter)
        private static readonly Counter<long> _itemsRemovedCounter = _meter.CreateCounter<long>(
            "cart.items_removed",
            unit: "{item}",
            description: "Total number of items removed from carts"
        );

        // Business metric: cart size histogram (how many items in cart at checkout time)
        private static readonly Histogram<int> _cartSizeHistogram = _meter.CreateHistogram<int>(
            "cart.size_at_view",
            unit: "{item}",
            description: "Distribution of cart sizes when users view their cart"
        );

        // Business metric: empty cart retrievals (possible abandonment signal)
        private static readonly Counter<long> _emptyCartRetrievalCounter = _meter.CreateCounter<long>(
            "cart.empty_retrievals",
            unit: "{retrieval}",
            description: "Number of times an empty cart was retrieved (abandonment signal)"
        );

        // ── Instrumented AddItem ──────────────────────────────────────────
        public override async Task<Empty> AddItem(
            AddItemRequest request, ServerCallContext context)
        {
            using var activity = _tracer.StartActivity("add-item-to-cart");

            activity?.SetTag("user.id", request.UserId);
            activity?.SetTag("product.id", request.Item.ProductId);
            activity?.SetTag("product.quantity", request.Item.Quantity);
            activity?.SetTag("cart.operation", "add");

            try
            {
                await _cartStore.AddItemAsync(request.UserId, request.Item.ProductId, request.Item.Quantity);

                _itemsAddedCounter.Add(request.Item.Quantity,
                    new KeyValuePair<string, object?>("product.id", request.Item.ProductId)
                );

                activity?.SetStatus(ActivityStatusCode.Ok);
                return Empty.DefaultInstance;
            }
            catch (Exception ex)
            {
                activity?.RecordException(ex);
                activity?.SetStatus(ActivityStatusCode.Error, ex.Message);
                throw new RpcException(new Status(StatusCode.Internal, ex.ToString()));
            }
        }

        // ── Instrumented GetCart ──────────────────────────────────────────
        public override async Task<Cart> GetCart(
            GetCartRequest request, ServerCallContext context)
        {
            using var activity = _tracer.StartActivity("get-cart-contents");
            activity?.SetTag("user.id", request.UserId);

            try
            {
                var cart = await _cartStore.GetCartAsync(request.UserId);
                var itemCount = cart?.Items?.Count ?? 0;

                activity?.SetTag("cart.item_count", itemCount);
                activity?.SetTag("cart.is_empty", itemCount == 0);

                _cartSizeHistogram.Record(itemCount,
                    new KeyValuePair<string, object?>("user.id", request.UserId)
                );

                if (itemCount == 0)
                {
                    _emptyCartRetrievalCounter.Add(1);
                    activity?.AddEvent(new ActivityEvent("empty-cart-detected",
                        tags: new ActivityTagsCollection
                        {
                            { "user.id", request.UserId }
                        }
                    ));
                }

                activity?.SetStatus(ActivityStatusCode.Ok);
                return cart ?? new Cart();
            }
            catch (Exception ex)
            {
                activity?.RecordException(ex);
                activity?.SetStatus(ActivityStatusCode.Error, ex.Message);
                throw new RpcException(new Status(StatusCode.Internal, ex.ToString()));
            }
        }

        // ── Instrumented EmptyCart ────────────────────────────────────────
        public override async Task<Empty> EmptyCart(
            EmptyCartRequest request, ServerCallContext context)
        {
            using var activity = _tracer.StartActivity("empty-cart");
            activity?.SetTag("user.id", request.UserId);
            activity?.SetTag("cart.operation", "clear");

            // Get current cart size before clearing (for abandonment metric)
            try
            {
                var cart = await _cartStore.GetCartAsync(request.UserId);
                var previousSize = cart?.Items?.Count ?? 0;
                activity?.SetTag("cart.previous_size", previousSize);

                if (previousSize > 0)
                {
                    _itemsRemovedCounter.Add(previousSize,
                        new KeyValuePair<string, object?>("reason", "cart_cleared")
                    );
                }

                await _cartStore.EmptyCartAsync(request.UserId);
                activity?.SetStatus(ActivityStatusCode.Ok);
                return Empty.DefaultInstance;
            }
            catch (Exception ex)
            {
                activity?.RecordException(ex);
                activity?.SetStatus(ActivityStatusCode.Error, ex.Message);
                throw new RpcException(new Status(StatusCode.Internal, ex.ToString()));
            }
        }
    }
}
