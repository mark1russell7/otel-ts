/**
 * The probe of the class "an ES module program loads a CommonJS copy of a peer". A `require()` of an exporter loads
 * its CommonJS build and a CommonJS copy of each OpenTelemetry dependency, next to their ES modules. The async path
 * loads the exporter with `import()` first, so the process loads no CommonJS module of an OpenTelemetry package.
 *
 * This file is apart from node-export-lazy.test.ts: that file loads an exporter through `require()`, and the module
 * cache of the process keeps it.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { preloadOtlpExporters } from "../../src/node-exporters.js";
import { spanProcessorsFromEnv } from "../../src/node-env.js";
import { loadPeer, preloadPeer } from "../../src/node-peer.js";

/** The OpenTelemetry packages in the CommonJS module cache of the process. */
function commonJsOpenTelemetry(): string[] {
  const names = new Set<string>();
  for (const path of Object.keys(createRequire(import.meta.url).cache)) {
    const match = /node_modules[\\/]@opentelemetry[\\/]([^\\/]+)[\\/](?!.*node_modules)/.exec(path);
    if (match?.[1] !== undefined) names.add(`@opentelemetry/${match[1]}`);
  }
  return [...names].sort();
}

describe("the ES module load of the OTLP exporters", () => {
  it("loads no CommonJS copy of an OpenTelemetry package for spans as OTLP JSON", async () => {
    const env = { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9", OTEL_EXPORTER_OTLP_PROTOCOL: "http/json" };
    const processors = await spanProcessorsFromEnv(env);
    expect(processors).toHaveLength(2);
    expect(commonJsOpenTelemetry()).toEqual([]);
    await Promise.all(processors.map((processor) => processor.shutdown()));
  });

  it("gives the preloaded ES module to the synchronous load", async () => {
    const name = "@opentelemetry/exporter-trace-otlp-http";
    await preloadPeer(name, "OTEL_TRACES_EXPORTER=otlp");
    const module: unknown = await import(name);
    expect(loadPeer(name, "OTEL_TRACES_EXPORTER=otlp")).toBe(module);
  });

  it("reads the protocol only of a signal with an OTLP exporter", async () => {
    // otel-ts does not send grpc: the protocol is an error only when the signal has an OTLP exporter.
    const grpc = { OTEL_EXPORTER_OTLP_PROTOCOL: "grpc", OTEL_LOGS_EXPORTER: "none", OTEL_METRICS_EXPORTER: "console" };
    await expect(preloadOtlpExporters(grpc, ["logs", "metrics"])).resolves.toBeUndefined();
    await expect(preloadOtlpExporters(grpc, ["traces"])).rejects.toThrow(RangeError);
  });

  it("names the package and the setting when a preloaded peer is not installed", async () => {
    await expect(preloadPeer("@opentelemetry/exporter-not-a-package", "OTEL_TRACES_EXPORTER=otlp")).rejects.toThrow(
      "OTEL_TRACES_EXPORTER=otlp needs the package @opentelemetry/exporter-not-a-package. Install it next to @mark1russell7/otel-ts.",
    );
  });
});
