/**
 * The probe of the class "an entry loads a peer that its settings do not use". A service that sends only spans as
 * OTLP JSON must not load the five other OTLP exporters. Thus it installs only the exporter that it uses.
 *
 * Two checks hold it. A static import of an unused exporter loads a mock that throws. A load through `require()`
 * of an unused exporter shows in the module cache.
 */
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startNodeContext, type NodeContext } from "../../src/node-context.js";
import { exportSpanProcessors } from "../../src/node-export.js";
import { otlpExporterPackage } from "../../src/node-exporters.js";
import { loadPeer } from "../../src/node-peer.js";

vi.mock("@opentelemetry/exporter-trace-otlp-proto", () => {
  throw new Error("an import loaded @opentelemetry/exporter-trace-otlp-proto");
});
vi.mock("@opentelemetry/exporter-logs-otlp-http", () => {
  throw new Error("an import loaded @opentelemetry/exporter-logs-otlp-http");
});
vi.mock("@opentelemetry/exporter-logs-otlp-proto", () => {
  throw new Error("an import loaded @opentelemetry/exporter-logs-otlp-proto");
});
vi.mock("@opentelemetry/exporter-metrics-otlp-http", () => {
  throw new Error("an import loaded @opentelemetry/exporter-metrics-otlp-http");
});
vi.mock("@opentelemetry/exporter-metrics-otlp-proto", () => {
  throw new Error("an import loaded @opentelemetry/exporter-metrics-otlp-proto");
});

/** The exporter packages in the CommonJS module cache of the process. */
function loadedExporters(): string[] {
  const cache = createRequire(import.meta.url).cache;
  const names = new Set<string>();
  for (const path of Object.keys(cache)) {
    const match = /@opentelemetry[\\/](exporter-(?:trace|logs|metrics)-otlp-(?:http|proto))[\\/]/.exec(path);
    if (match?.[1] !== undefined) names.add(`@opentelemetry/${match[1]}`);
  }
  return [...names].sort();
}

let started: NodeContext | undefined;

afterEach(async () => {
  await started?.shutdown();
  started = undefined;
});

describe("the load of the OTLP exporters", () => {
  it("loads only the JSON trace exporter for spans as OTLP JSON", () => {
    const env = { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9", OTEL_EXPORTER_OTLP_PROTOCOL: "http/json" };
    const processors = exportSpanProcessors({ env });
    started = startNodeContext({ serviceName: "lazy-probe", spanProcessors: processors, env: {} });
    expect(processors).toHaveLength(2);
    expect(loadedExporters()).toEqual(["@opentelemetry/exporter-trace-otlp-http"]);
  });

  it("names the package of each signal and protocol", () => {
    expect(otlpExporterPackage("traces", "http/json")).toBe("@opentelemetry/exporter-trace-otlp-http");
    expect(otlpExporterPackage("traces", "http/protobuf")).toBe("@opentelemetry/exporter-trace-otlp-proto");
    expect(otlpExporterPackage("logs", "http/json")).toBe("@opentelemetry/exporter-logs-otlp-http");
    expect(otlpExporterPackage("metrics", "http/protobuf")).toBe("@opentelemetry/exporter-metrics-otlp-proto");
  });

  it("names the package and the setting when a peer is not installed", () => {
    expect(() => loadPeer("@opentelemetry/exporter-not-a-package", "OTEL_TRACES_EXPORTER=otlp")).toThrow(
      "OTEL_TRACES_EXPORTER=otlp needs the package @opentelemetry/exporter-not-a-package. Install it next to @mark1russell7/otel-ts.",
    );
  });
});
