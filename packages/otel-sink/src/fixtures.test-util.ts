/** The bodies of OTLP JSON for the tests, and a free port */
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LogsExport, MetricsExport, OtlpExemplar, TracesExport } from "./otlp.ts";

/** This function gives a free TCP port of the loopback interface. */
export const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

/** A time in milliseconds as OTLP JSON gives it: nanoseconds in a string */
export const nanos = (ms: number): string => (BigInt(ms) * 1_000_000n).toString();

/** A trace id of 32 hex digits from a number */
export const traceId = (n: number): string => n.toString(16).padStart(32, "0");
/** A span id of 16 hex digits from a number */
export const spanId = (n: number): string => n.toString(16).padStart(16, "0");

/** The options of one span of `traces` */
export interface SpanSpec {
  readonly trace: number;
  readonly span: number;
  readonly parent?: number;
  readonly name?: string;
  readonly startMs: number;
  readonly durationMs: number;
  readonly error?: boolean;
  readonly service?: string;
  /** More attributes of the span, after `http.response.status_code` */
  readonly attributes?: { readonly [key: string]: string };
  /** No `http.response.status_code`: the span has only `attributes` */
  readonly bare?: boolean;
  /** The kind of the span, as the number of OTLP. The default is 2, a server span. */
  readonly kind?: number;
  /** The status code: 0 unset, 1 ok, 2 error. The default is 2 for `error`, and else 0. */
  readonly statusCode?: number;
  readonly statusMessage?: string;
  /** More attributes of the span with their types: an integer, a double or a boolean */
  readonly values?: { readonly [key: string]: string | number | boolean };
  /** More attributes of the resource of the span, after `service.name` */
  readonly resource?: { readonly [key: string]: string };
  /** The links of the span to other spans, by the numbers of their trace and span, with their attributes */
  readonly links?: readonly { readonly trace: number; readonly span: number; readonly attributes?: { readonly [key: string]: string } }[];
}

/** The OTLP value of a string, a number or a boolean. A whole number is an integer. */
const anyValueOf = (value: string | number | boolean) =>
  typeof value === "string"
    ? { stringValue: value }
    : typeof value === "boolean"
      ? { boolValue: value }
      : Number.isInteger(value)
        ? { intValue: String(value) }
        : { doubleValue: value };

/** This function gives an export of traces with one resource for each service and its resource attributes. */
export const traces = (spans: readonly SpanSpec[]): TracesExport => {
  const byResource = new Map<string, SpanSpec[]>();
  const keyOf = (span: SpanSpec): string => JSON.stringify([span.service ?? "api", span.resource ?? {}]);
  for (const span of spans) byResource.set(keyOf(span), [...(byResource.get(keyOf(span)) ?? []), span]);
  return {
    resourceSpans: [...byResource.values()].map((list) => ({
      resource: {
        attributes: [
          { key: "service.name", value: { stringValue: list[0]!.service ?? "api" } },
          ...Object.entries(list[0]!.resource ?? {}).map(([key, value]) => ({ key, value: { stringValue: value } })),
        ],
      },
      scopeSpans: [
        {
          spans: list.map((span) => ({
            traceId: traceId(span.trace),
            spanId: spanId(span.span),
            ...(span.parent === undefined ? {} : { parentSpanId: spanId(span.parent) }),
            name: span.name ?? "GET /",
            kind: span.kind ?? 2,
            startTimeUnixNano: nanos(span.startMs),
            endTimeUnixNano: nanos(span.startMs + span.durationMs),
            attributes: [
              ...(span.bare === true ? [] : [{ key: "http.response.status_code", value: { intValue: span.error === true ? "500" : "200" } }]),
              ...Object.entries(span.attributes ?? {}).map(([key, value]) => ({ key, value: { stringValue: value } })),
              ...Object.entries(span.values ?? {}).map(([key, value]) => ({ key, value: anyValueOf(value) })),
            ],
            status: { code: span.statusCode ?? (span.error === true ? 2 : 0), ...(span.statusMessage === undefined ? {} : { message: span.statusMessage }) },
            ...(span.links === undefined ? {} : { links: span.links.map((link) => ({
                    traceId: traceId(link.trace),
                    spanId: spanId(link.span),
                    ...(link.attributes === undefined ? {} : { attributes: Object.entries(link.attributes).map(([key, value]) => ({ key, value: { stringValue: value } })) }),
                  })),
                }),
          })),
        },
      ],
    })),
  };
};

/** The options of one log record of `logs` */
export interface LogSpec {
  readonly timeMs: number;
  readonly severity: number;
  readonly body: string;
  readonly trace?: number;
  readonly eventName?: string;
  readonly attributes?: { readonly [key: string]: string | number | boolean };
  /** More attributes of the record with their types: an integer, a double or a boolean */
  readonly values?: { readonly [key: string]: string | number | boolean };
}

/** This function gives an export of logs of one service. The default service is `api`. */
export const logs = (records: readonly LogSpec[], service = "api"): LogsExport => ({
  resourceLogs: [
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
      scopeLogs: [
        {
          logRecords: records.map((record) => ({
            timeUnixNano: nanos(record.timeMs),
            severityNumber: record.severity,
            body: { stringValue: record.body },
            ...(record.trace === undefined ? {} : { traceId: traceId(record.trace), spanId: spanId(1) }),
            ...(record.eventName === undefined ? {} : { eventName: record.eventName }),
            ...(record.attributes === undefined && record.values === undefined
              ? {}
              : { attributes: Object.entries({ ...record.attributes, ...record.values }).map(([key, value]) => ({ key, value: anyValueOf(value) })) }),
          })),
        },
      ],
    },
  ],
});

/** This function gives an export of metrics with one sum and one histogram of the service `api`, each with its unit. */
export const metrics = (timeMs: number, exemplars?: readonly OtlpExemplar[]): MetricsExport => ({
  resourceMetrics: [
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: "api" } }] },
      scopeMetrics: [
        {
          metrics: [
            { name: "requests", unit: "{request}", sum: { dataPoints: [{ timeUnixNano: nanos(timeMs), asInt: "7", attributes: [{ key: "route", value: { stringValue: "/" } }] }] } },
            {
              name: "duration",
              unit: "s",
              histogram: { dataPoints: [{ timeUnixNano: nanos(timeMs), count: "3", sum: 0.6, explicitBounds: [0.1, 1], bucketCounts: ["1", "2", "0"], ...(exemplars === undefined ? {} : { exemplars }) }] },
            },
          ],
        },
      ],
    },
  ],
});

/** The documented examples of the Grafana APIs, with the source of each one */
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures", "grafana");

/** A documented example: its source, its body, and `strict` when the answer must have no other field */
export interface Fixture {
  readonly source: string;
  readonly strict?: boolean;
  readonly body: unknown;
}

export const fixture = (name: string): Fixture => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8")) as Fixture;

const kindOf = (value: unknown): string => (value === null ? "null" : Array.isArray(value) ? "array" : typeof value);

/**
 * This function gives the differences between the shape of an answer and the shape of a documented example. Each field
 * of the example must be in the answer with the same kind. Each item of an array of the answer must have the shape of
 * the first item of the example. The fields of an object with free keys (labels) are not compared. With `strict`, a
 * field of the answer that the example does not have is also a difference.
 */
export const differences = (answer: unknown, example: unknown, strict: boolean, path = "$"): string[] => {
  if (kindOf(answer) !== kindOf(example)) return [`${path}: ${kindOf(answer)} is not ${kindOf(example)}`];
  if (Array.isArray(example) && Array.isArray(answer)) {
    if (example.length === 0) return [];
    // A tuple of mixed kinds, for example [seconds, "value"], compares each place.
    const tuple = example.length > 1 && new Set(example.map(kindOf)).size > 1;
    return answer.flatMap((item, i) => differences(item, tuple ? example[i] : example[0], strict, `${path}[${String(i)}]`));
  }
  if (kindOf(example) !== "object") return [];
  const free = /\.(stream|metric)$|\.data\[\d+\]$/.test(path) || path.endsWith(".stats");
  if (free) return [];
  const a = answer as Record<string, unknown>;
  const e = example as Record<string, unknown>;
  const missing = Object.keys(e)
    .filter((key) => !(key in a))
    .map((key) => `${path}.${key}: missing`);
  const extra = strict ? Object.keys(a).filter((key) => !(key in e)).map((key) => `${path}.${key}: not in the documented shape`) : [];
  return [...missing, ...extra, ...Object.keys(e).filter((key) => key in a).flatMap((key) => differences(a[key], e[key], strict, `${path}.${key}`))];
};

/** This function starts the command `otel-sink` with its files in `folder`, and waits until its API answers. */
export const startCommand = async (folder: string, port: number, env: Readonly<Record<string, string>>): Promise<ChildProcess> => {
  const child = spawn(process.execPath, [fileURLToPath(new URL("./main.ts", import.meta.url))], {
    env: { PATH: process.env["PATH"] ?? "", HOME: folder, USERPROFILE: folder, XDG_STATE_HOME: folder, SINK_DB: join(folder, "sink.db"), PORT: String(port), PROBE_PORT: String(await freePort()), ...env },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let text = "";
  child.stderr?.setEncoding("utf8").on("data", (part: string) => (text += part));
  for (let i = 0; i < 200 && child.exitCode === null; i++) {
    const up = await fetch(`http://127.0.0.1:${String(port)}/api/health`).then(
      (answer) => answer.ok,
      () => false,
    );
    if (up) return child;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  child.kill("SIGKILL");
  throw new Error(`the sink did not start: ${text}`);
};

/** This function stops a command of `startCommand`, and waits for its exit. */
export const stopCommand = async (child: ChildProcess): Promise<void> => {
  if (child.exitCode !== null) return;
  const ended = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await ended;
};
