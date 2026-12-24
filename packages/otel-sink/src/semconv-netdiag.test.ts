/**
 * The registry of the estimates of a network path, `@mark1russell7/netdiag`: `semconv/model/netdiag.yaml` of the
 * repository. This test makes the file and its samples (`semconv/samples/netdiag.json`) from the catalog
 * `ESTIMATE_METRICS` of the installed package, and CI checks the two with OpenTelemetry Weaver.
 * `UPDATE_SEMCONV_SAMPLES=1` writes them. A new estimate, a new unit or a new attribute of the package thus fails this
 * test until the registry has it. The test `netdiag-points.test.ts` reads the same metrics back from the sink.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ESTIMATE_METRICS, estimateAttributes, VISIT_ROLES } from "@mark1russell7/netdiag";
import { describe, expect, it } from "vitest";

const semconv = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "semconv");

/** The attributes that the package defines, with the examples of each */
const ATTRIBUTES: Readonly<Record<string, { readonly brief: string; readonly examples: readonly string[] }>> = {
  "netdiag.probe.id": { brief: "The id of the probe that measured the path.", examples: ["icmp.ping", "path.tshark"] },
  "netdiag.role": { brief: "The role of the host in the check. No attribute names the host, because its name can be private.", examples: VISIT_ROLES },
};
/** The attribute of the conventions that an estimate has */
const FAMILY = "network.type";

const metrics = Object.entries(ESTIMATE_METRICS);

const model = (): string =>
  [
    "# The estimates of a network path, from @mark1russell7/netdiag. packages/otel-sink/src/semconv-netdiag.test.ts makes",
    "# this file from the catalog of the installed package. Do not edit it. UPDATE_SEMCONV_SAMPLES=1 writes it.",
    "groups:",
    "  - id: registry.netdiag",
    "    type: attribute_group",
    "    display_name: Network path attributes",
    "    brief: The attributes of the estimates of a network path.",
    "    attributes:",
    ...Object.entries(ATTRIBUTES).flatMap(([name, { brief, examples }]) => [
      `      - id: ${name}`,
      "        type: string",
      "        stability: development",
      `        brief: ${JSON.stringify(brief)}`,
      `        examples: [${examples.map((example) => JSON.stringify(example)).join(", ")}]`,
    ]),
    ...metrics.flatMap(([name, { unit, description }]) => [
      "",
      `  - id: metric.${name}`,
      "    type: metric",
      `    metric_name: ${name}`,
      "    stability: development",
      `    brief: ${JSON.stringify(description)}`,
      "    instrument: gauge",
      `    unit: ${JSON.stringify(unit)}`,
      "    attributes:",
      "      - ref: netdiag.probe.id",
      "        requirement_level: required",
      "      - ref: netdiag.role",
      "        requirement_level: recommended",
      `      - ref: ${FAMILY}`,
      "        requirement_level: recommended",
    ]),
    "",
  ].join("\n");

/** One sample for each metric: a point with the probe only, and a point with each attribute. */
const samples = (): string => {
  const point = (attributes: Readonly<Record<string, unknown>>) => ({ attributes: Object.entries(attributes).map(([name, value]) => ({ name, value })), value: 0 });
  const list = metrics.map(([name, { unit }]) => ({
    metric: { name, instrument: "gauge", unit, data_points: [point({ "netdiag.probe.id": "x" }), point({ "netdiag.probe.id": "x", "netdiag.role": "target", [FAMILY]: "ipv4" })] },
  }));
  return `${JSON.stringify(list, null, 2)}\n`;
};

/** This function compares a file of the registry with its text, and writes it first when `UPDATE_SEMCONV_SAMPLES=1`. */
const pinned = (file: string, text: string): void => {
  const path = resolve(semconv, file);
  if (process.env["UPDATE_SEMCONV_SAMPLES"] === "1") writeFileSync(path, text);
  expect(readFileSync(path, "utf8").replaceAll("\r\n", "\n")).toBe(text);
};

describe("the registry of the estimates of a network path", () => {
  it("is the model and the samples of the catalog of the installed package", () => {
    pinned("model/netdiag.yaml", model());
    pinned("samples/netdiag.json", samples());
  });

  it("has the loss and the delay of a check, with their units", () => {
    const text = readFileSync(resolve(semconv, "model/netdiag.yaml"), "utf8");
    expect(text).toMatch(/metric_name: netdiag\.loss\n(?: {4}.*\n)*? {4}unit: "1"\n/);
    expect(text).toMatch(/metric_name: netdiag\.delay\n(?: {4}.*\n)*? {4}unit: "s"\n/);
  });

  it("has each attribute that the package puts on an estimate", () => {
    const all = estimateAttributes({ name: "netdiag.loss", value: 0, probe: "icmp.ping", family: "ipv4" } as Parameters<typeof estimateAttributes>[0], "target");
    expect(Object.keys(all).sort()).toEqual([...Object.keys(ATTRIBUTES), FAMILY].sort());
  });
});
