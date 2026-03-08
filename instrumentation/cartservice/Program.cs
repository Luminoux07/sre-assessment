// instrumentation/cartservice/Program.cs
// Full OpenTelemetry setup for cartservice (.NET / C#)
// Merge this configuration into: src/cartservice/src/Program.cs

using System;
using System.Diagnostics;
using System.Diagnostics.Metrics;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using OpenTelemetry;
using OpenTelemetry.Metrics;
using OpenTelemetry.Resources;
using OpenTelemetry.Trace;
using StackExchange.Redis;

var builder = WebApplication.CreateBuilder(args);

var otlpEndpoint = Environment.GetEnvironmentVariable("OTEL_EXPORTER_OTLP_ENDPOINT") 
    ?? "http://otel-agent:4317";
var serviceName = Environment.GetEnvironmentVariable("OTEL_SERVICE_NAME") 
    ?? "cartservice";
var serviceVersion = Environment.GetEnvironmentVariable("APP_VERSION") 
    ?? "1.0.0";
var environment = Environment.GetEnvironmentVariable("ENV") 
    ?? "assessment";

// ── OpenTelemetry setup ───────────────────────────────────────────────────
builder.Services.AddOpenTelemetry()
    .ConfigureResource(resource => resource
        .AddService(
            serviceName: serviceName,
            serviceVersion: serviceVersion
        )
        .AddAttributes(new[]
        {
            new KeyValuePair<string, object>("deployment.environment", environment),
            new KeyValuePair<string, object>("service.namespace", "online-boutique"),
        })
        .AddEnvironmentVariableDetector()
    )
    .WithTracing(tracing => tracing
        // Auto-instrumentation
        .AddAspNetCoreInstrumentation(options =>
        {
            options.RecordException = true;
            options.Filter = (httpContext) =>
                !httpContext.Request.Path.StartsWithSegments("/health");
        })
        .AddHttpClientInstrumentation(options =>
        {
            options.RecordException = true;
        })
        .AddGrpcClientInstrumentation()
        // Redis client instrumentation — traces all Redis commands
        .AddRedisInstrumentation(options =>
        {
            options.SetVerboseDatabaseStatements = true;
        })
        // Our custom activity source
        .AddSource("cartservice.custom")
        .AddOtlpExporter(options =>
        {
            options.Endpoint = new Uri(otlpEndpoint);
            options.Protocol = OpenTelemetry.Exporter.OtlpExportProtocol.Grpc;
        })
    )
    .WithMetrics(metrics => metrics
        .AddAspNetCoreInstrumentation()
        .AddRuntimeInstrumentation()
        .AddMeter("cartservice.metrics")
        .AddOtlpExporter(options =>
        {
            options.Endpoint = new Uri(otlpEndpoint);
            options.Protocol = OpenTelemetry.Exporter.OtlpExportProtocol.Grpc;
        })
    );

builder.Services.AddGrpc();
builder.Services.AddSingleton<ICartStore, RedisCartStore>();

var app = builder.Build();
app.MapGrpcService<CartService>();
app.MapGet("/health", () => "OK");
app.Run();
