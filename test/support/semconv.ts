/**
 * The helpers of the tests of the semantic conventions: the samples of Weaver from the records of the SDK, their
 * stable shapes, and the names that the registry of `semconv/model` knows.
 *
 * A live capture has ids, times, paths of the machine and durations. Weaver examines the names and the types only.
 * Thus `shapesOf()` replaces each value with a value of the same type, removes the copies and sorts the samples.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReadableLogRecord } from "@opentelemetry/sdk-logs";
import { DataPointType, type ResourceMetrics } from "@opentelemetry/sdk-metrics";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";
import type { AnyValue, KeyValue, LogsExport, MetricsExport, OtlpMetric, TracesExport } from "../../src/otlp-json.js";
import type { WeaverAttribute, WeaverSample, WeaverValue } from "../../src/weaver.js";

/** The folder `semconv` of the repository */
export const semconvFolder = join(resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."), "semconv");

/** The double attributes of the conventions that the samples have. The registry does not give their type. */
const UPSTREAM_DOUBLES = ["browser.web_vital.value", "browser.web_vital.delta"];

// The records of the SDK as OTLP JSON

function anyValue(value: unknown): AnyValue {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number") return Number.isInteger(value) ? { intValue: value } : { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(anyValue) } };
  return { stringValue: JSON.stringify(value) };
}

const pairs = (attributes: Readonly<Record<string, unknown>>): KeyValue[] =>
  Object.entries(attributes)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ({ key, value: anyValue(value) }));

/** This function gives the OTLP body of finished spans. */
export const tracesBody = (spans: readonly ReadableSpan[]): TracesExport => ({
  resourceSpans: spans.map((span) => ({
    resource: { attributes: pairs(span.resource.attributes) },
    // The kind of OTLP starts at 1, and the kind of the API starts at 0
    scopeSpans: [{ spans: [{ traceId: "", spanId: "", name: span.name, kind: span.kind + 1, attributes: pairs(span.attributes) }] }],
  })),
});

/** This function gives the OTLP body of emitted log records. */
export const logsBody = (records: readonly ReadableLogRecord[]): LogsExport => ({
  resourceLogs: records.map((record) => ({
    resource: { attributes: pairs(record.resource.attributes) },
    scopeLogs: [
      {
        logRecords: [
          {
            eventName: record.eventName ?? "",
            severityNumber: record.severityNumber ?? 0,
            severityText: record.severityText ?? "",
            attributes: pairs(record.attributes),
          },
        ],
      },
    ],
  })),
});

/** This function gives the OTLP body of collected metrics. */
export const metricsBody = (collections: readonly ResourceMetrics[]): MetricsExport => ({
  resourceMetrics: collections.map((collection) => ({
    resource: { attributes: pairs(collection.resource.attributes) },
    scopeMetrics: collection.scopeMetrics.map((scope) => ({
      metrics: scope.metrics.map((metric): OtlpMetric => {
        const base = { name: metric.descriptor.name, unit: metric.descriptor.unit };
        const points = metric.dataPoints.map((point) => ({ asDouble: 0, attributes: pairs(point.attributes) }));
        if (metric.dataPointType === DataPointType.GAUGE) return { ...base, gauge: { dataPoints: points } };
        if (metric.dataPointType === DataPointType.SUM) return { ...base, sum: { isMonotonic: metric.isMonotonic, dataPoints: points } };
        return { ...base, histogram: { dataPoints: points.map(({ attributes }) => ({ count: 1, sum: 0, attributes })) } };
      }),
    })),
  })),
});

// The shapes of the samples

const byText = (a: unknown, b: unknown): number => JSON.stringify(a).localeCompare(JSON.stringify(b), "en");

const distinct = <T>(values: readonly T[]): T[] => [...new Map(values.map((value) => [JSON.stringify(value), value])).values()].sort(byText);

function placeholder(value: WeaverValue, double: boolean): WeaverValue {
  if (typeof value === "string") return "x";
  if (typeof value === "boolean") return false;
  if (typeof value === "number") return double || !Number.isInteger(value) ? 0.5 : 0;
  return value.length === 0 ? ["x"] : [placeholder(value[0]!, double) as string];
}

/**
 * This function gives the stable shapes of samples: each value is a value of the same type, the attributes are in the
 * order of their names, and the samples have no copies. A number of a `double` attribute is 0.5, also when the
 * capture had an integer.
 */
export function shapesOf(samples: readonly WeaverSample[], doubles: ReadonlySet<string> = registry().doubles): WeaverSample[] {
  const shape = (attributes: readonly WeaverAttribute[]): WeaverAttribute[] =>
    attributes.map(({ name, value }) => ({ name, value: placeholder(value, doubles.has(name)) })).sort((a, b) => a.name.localeCompare(b.name, "en"));
  // One sample for each metric, with one data point for each set of attribute names
  const metrics = new Map<string, Extract<WeaverSample, { metric: unknown }>["metric"]>();
  const others: WeaverSample[] = [];
  for (const sample of samples) {
    if ("resource" in sample) others.push({ resource: { attributes: shape(sample.resource.attributes) } });
    else if ("span" in sample) others.push({ span: { ...sample.span, attributes: shape(sample.span.attributes) } });
    else if ("log" in sample) others.push({ log: { ...sample.log, body: "x", attributes: shape(sample.log.attributes) } });
    else {
      const { name, instrument, unit } = sample.metric;
      const points = sample.metric.data_points.map((point) => ({
        attributes: shape(point.attributes),
        ...(instrument === "histogram" ? { count: 1, sum: 0 } : { value: 0 }),
      }));
      const earlier = metrics.get(name)?.data_points ?? [];
      metrics.set(name, { name, instrument, unit, data_points: distinct([...earlier, ...points]) });
    }
  }
  return distinct([...others, ...[...metrics.values()].map((metric) => ({ metric }))]);
}

/** This function compares samples with their file, and writes the file first when `UPDATE_SEMCONV_SAMPLES=1`. */
export function pinnedSamples(name: string, samples: readonly WeaverSample[]): WeaverSample[] {
  const file = join(semconvFolder, "samples", name);
  if (process.env["UPDATE_SEMCONV_SAMPLES"] === "1") writeFileSync(file, `${JSON.stringify(samples, null, 2)}\n`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as WeaverSample[]) : [];
}

// The names of the registry

/**
 * The attribute names that the registry cannot have. lag sends a metric attribute `page`, and `page` is also the
 * namespace of `page.state` and the other attributes of page health. Weaver refuses a registry with an attribute and a
 * namespace of one name. The rename of either one ends this (roadmap S2 or S5).
 */
export const NOT_REGISTRABLE: ReadonlySet<string> = new Set(["page"]);

/** The names that the registry knows: its own definitions, its references and its imports */
export interface Registry {
  readonly attributes: ReadonlySet<string>;
  /** The prefixes of the attributes of a `template` type, for example `page.sample.` */
  readonly templates: readonly string[];
  /** The attributes of the type `double` */
  readonly doubles: ReadonlySet<string>;
  readonly events: ReadonlySet<string>;
  readonly metrics: ReadonlySet<string>;
}

/** This function reads the names of each YAML file of `semconv/model`. The files have one layout, so lines are enough. */
export function registry(): Registry {
  const attributes = new Set<string>();
  const templates: string[] = [];
  const doubles = new Set<string>(UPSTREAM_DOUBLES);
  const events = new Set<string>();
  const metrics = new Set<string>();
  const model = join(semconvFolder, "model");
  for (const file of readdirSync(model).filter((name) => name.endsWith(".yaml") && name !== "manifest.yaml")) {
    let defined: string | undefined;
    let imports: Set<string> | undefined;
    for (const line of readFileSync(join(model, file), "utf8").split(/\r?\n/)) {
      const attribute = /^ {6}- (id|ref): (\S+)$/.exec(line);
      const type = /^ {8}type: (\S+)$/.exec(line);
      const signal = /^ {4}(name|metric_name): (\S+)$/.exec(line);
      const list = /^ {2}(metrics|events):$/.exec(line);
      const item = /^ {4}- (\S+)$/.exec(line);
      if (/^\S/.test(line)) imports = undefined;
      if (attribute) {
        defined = attribute[2]!;
        attributes.add(defined);
      } else if (type && defined) {
        if (type[1] === "double") doubles.add(defined);
        if (type[1]!.startsWith("template[")) templates.push(`${defined}.`);
      } else if (signal) {
        (signal[1] === "name" ? events : metrics).add(signal[2]!);
      } else if (list) {
        imports = list[1] === "metrics" ? metrics : events;
      } else if (item && imports) {
        imports.add(item[1]!);
      }
    }
  }
  return { attributes, templates, doubles, events, metrics };
}

/**
 * This function gives each name of the samples that the registry does not know, as `attribute x`, `event x` or
 * `metric x`. Weaver reports the same names as `missing_attribute`, `missing_event` and `missing_metric`. Thus a test
 * finds a new name before CI starts Weaver.
 */
export function unknownNames(samples: readonly WeaverSample[], known: Registry = registry()): string[] {
  const unknown = new Set<string>();
  const examine = (attributes: readonly WeaverAttribute[]): void => {
    for (const { name } of attributes) {
      if (NOT_REGISTRABLE.has(name)) continue;
      if (!known.attributes.has(name) && !known.templates.some((prefix) => name.startsWith(prefix))) unknown.add(`attribute ${name}`);
    }
  };
  for (const sample of samples) {
    if ("resource" in sample) examine(sample.resource.attributes);
    else if ("span" in sample) examine(sample.span.attributes);
    else if ("log" in sample) {
      examine(sample.log.attributes);
      if (sample.log.event_name !== "" && !known.events.has(sample.log.event_name)) unknown.add(`event ${sample.log.event_name}`);
    } else {
      if (!known.metrics.has(sample.metric.name)) unknown.add(`metric ${sample.metric.name}`);
      for (const point of sample.metric.data_points) examine(point.attributes);
    }
  }
  return [...unknown].sort();
}
