/**
 * The registry of the names of `@mark1russell7/lag`, which `init()` sends: `semconv/model/lag.yaml`. This test makes
 * the file from the catalog of lag and pins it. `UPDATE_SEMCONV_SAMPLES=1` writes the file. Thus a new metric, event
 * or attribute of lag turns this test red until the registry has it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EVENT_CATALOG, EVENT_TIME_ATTRIBUTE, METRIC_CATALOG, SPAN_CATALOG } from "@mark1russell7/lag";
import * as stable from "@opentelemetry/semantic-conventions";
import * as incubating from "@opentelemetry/semantic-conventions/incubating";
import { NOT_REGISTRABLE, registry, semconvFolder } from "../support/semconv.js";

const conventions = Object.entries({ ...incubating, ...stable });
/** The values of the constants of the conventions with one prefix */
const upstream = (prefix: string): ReadonlySet<string> =>
  new Set(conventions.flatMap(([name, value]) => (name.startsWith(prefix) && typeof value === "string" ? [value] : [])));
const upstreamAttributes = upstream("ATTR_");
const upstreamEvents = upstream("EVENT_");

/** The catalog names the values of the attribution of a vital with one wildcard. These are the names that lag sends. */
const VITAL_DOUBLES = ["inp", "cls", "lcp", "fcp", "ttfb", "input_delay_ms", "processing_duration_ms", "presentation_delay_ms"];
const VITAL_STRINGS = ["interaction_target", "interaction_type", "largest_shift_target", "target", "url"];

const DOUBLES = new Set([
  "duration_ms",
  "blocking_duration_ms",
  "script.duration_ms",
  "magnitude_ms",
  "skew_ms",
  "lateness_ms",
  ...VITAL_DOUBLES.map((name) => `lag.web_vital.${name}`),
]);
const INTEGERS = new Set(["line_number"]);

/** The names that another file of the registry defines. A metric of lag refers to them. */
const definedElsewhere = new Set(
  readFileSync(join(semconvFolder, "model", "attributes.yaml"), "utf8")
    .split(/\r?\n/)
    .flatMap((line) => /^ {6}- id: (\S+)$/.exec(line)?.[1] ?? []),
);

/** Each attribute name of the catalog, and the names that lag adds to an event or a metric point */
function attributeNames(): string[] {
  const names = new Set<string>([EVENT_TIME_ATTRIBUTE, "url.template", "session.id"]);
  for (const metric of METRIC_CATALOG) for (const name of Object.keys(metric.attributes)) names.add(name);
  for (const signal of [...EVENT_CATALOG, ...SPAN_CATALOG]) for (const name of signal.attributes) names.add(name);
  if (names.delete("lag.web_vital.*")) for (const name of [...VITAL_DOUBLES, ...VITAL_STRINGS]) names.add(`lag.web_vital.${name}`);
  return [...names].filter((name) => !NOT_REGISTRABLE.has(name)).sort();
}

const quoted = (value: string): string => JSON.stringify(value);

function attribute(name: string): string[] {
  if (upstreamAttributes.has(name)) return [`      - ref: ${name}`];
  const [type, example] = DOUBLES.has(name) ? ["double", "12.5"] : INTEGERS.has(name) ? ["int", "1"] : ["string", quoted("x")];
  return [
    `      - id: ${name}`,
    `        type: ${type}`,
    "        stability: development",
    `        brief: ${quoted(`The attribute ${name} of the monitors of lag.`)}`,
    `        examples: [${example}]`,
  ];
}

const refs = (names: readonly string[]): string[] =>
  names.length === 0 ? [] : ["    attributes:", ...names.flatMap((name) => [`      - ref: ${name}`, "        requirement_level: recommended"])];

function lagRegistry(): string {
  const own = EVENT_CATALOG.filter((event) => !upstreamEvents.has(event.name));
  const imported = EVENT_CATALOG.filter((event) => upstreamEvents.has(event.name));
  return [
    "# The names of @mark1russell7/lag, which init() sends. test/node/semconv-lag.test.ts makes this file from the catalog",
    "# of lag. Do not edit it. UPDATE_SEMCONV_SAMPLES=1 writes it again.",
    `# Not here: ${[...NOT_REGISTRABLE].join(", ")}. A name of lag that is also a namespace of the registry (test/support/semconv.ts).`,
    "imports:",
    "  events:",
    ...imported.map((event) => `    - ${event.name}`),
    "groups:",
    "  - id: registry.lag",
    "    type: attribute_group",
    "    display_name: Lag monitor attributes",
    "    brief: The attributes of the metrics, events and spans of the monitors of lag.",
    "    attributes:",
    ...attributeNames().filter((name) => !definedElsewhere.has(name)).flatMap(attribute),
    ...own.flatMap((event) => [
      "",
      `  - id: event.${event.name}`,
      "    type: event",
      `    name: ${event.name}`,
      "    stability: development",
      `    brief: ${quoted(event.description)}`,
      ...refs(event.attributes.filter((name) => name !== "lag.web_vital.*")),
    ]),
    ...METRIC_CATALOG.flatMap((metric) => [
      "",
      `  - id: metric.${metric.name}`,
      "    type: metric",
      `    metric_name: ${metric.name}`,
      "    stability: development",
      `    brief: ${quoted(metric.description)}`,
      `    instrument: ${metric.kind}`,
      `    unit: ${quoted(metric.unit)}`,
      ...refs(Object.keys(metric.attributes).filter((name) => !NOT_REGISTRABLE.has(name))),
    ]),
    "",
  ].join("\n");
}

describe("the registry of the names of lag", () => {
  it("is the registry of the catalog of lag", () => {
    const file = join(semconvFolder, "model", "lag.yaml");
    const text = lagRegistry();
    if (process.env["UPDATE_SEMCONV_SAMPLES"] === "1") writeFileSync(file, text);
    expect(readFileSync(file, "utf8").replaceAll("\r\n", "\n")).toEqual(text);
  });

  it("has no attribute that is also a namespace of another attribute", () => {
    // Weaver refuses `page.state` when the registry has an attribute `page`
    const names = registry().attributes;
    const namespaces = (name: string): string[] => name.split(".").slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join("."));
    expect([...names].flatMap((name) => namespaces(name).filter((namespace) => names.has(namespace)).map((namespace) => `${namespace} and ${name}`))).toEqual([]);
  });
});
