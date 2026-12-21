import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { spanLogsLink, traceLogsLink } from "../src/correlations.ts";
import type { ViewLink } from "../src/link.ts";
import { logql } from "../../otel-sink/src/logql.ts";
import { logRows } from "../../otel-sink/src/otlp.ts";
import { trace } from "../../otel-sink/src/query.ts";
import { spanRows } from "../../otel-sink/src/otlp.ts";
import { openStore } from "../../otel-sink/src/store.ts";

const T0 = Date.UTC(2026, 11, 21, 12, 0, 0);
const SERVICES = ["api", "billing", "mail"] as const;
const nanos = (ms: number): string => String(BigInt(ms) * 1_000_000n);
const hex = (n: number, length: number): string => n.toString(16).padStart(length, "0");

/** One span of the fixture: its trace, its service and its start, and the log records of the span */
interface SpanSpec {
  readonly trace: number;
  readonly service: (typeof SERVICES)[number];
  readonly startS: number;
  readonly logs: number;
}

/** One service of the fixture as OTLP exports of traces and logs */
const exportsOf = (specs: readonly SpanSpec[]) => {
  const resource = (service: string) => ({ attributes: [{ key: "service.name", value: { stringValue: service } }] });
  const spans = specs.map((spec, i) => ({ spec, traceId: hex(spec.trace + 1, 32), spanId: hex(i + 1, 16), startMs: T0 + spec.startS * 1000 }));
  return {
    traces: {
      resourceSpans: spans.map((s) => ({
        resource: resource(s.spec.service),
        scopeSpans: [{ spans: [{ traceId: s.traceId, spanId: s.spanId, name: "work", kind: 1, startTimeUnixNano: nanos(s.startMs), endTimeUnixNano: nanos(s.startMs + 200) }] }],
      })),
    },
    logs: {
      resourceLogs: spans.map((s) => ({
        resource: resource(s.spec.service),
        scopeLogs: [
          {
            logRecords: Array.from({ length: s.spec.logs }, (_, k) => ({
              timeUnixNano: nanos(s.startMs + 10 * k),
              severityNumber: 9,
              body: { stringValue: `${s.spanId} line ${k}` },
              traceId: s.traceId,
              spanId: s.spanId,
            })),
          },
        ],
      })),
    },
  };
};

const specArb: fc.Arbitrary<SpanSpec> = fc.record({
  trace: fc.integer({ min: 0, max: 3 }),
  service: fc.constantFrom(...SERVICES),
  startS: fc.integer({ min: 0, max: 600 }),
  logs: fc.integer({ min: 0, max: 3 }),
});

describe("the links from a trace to its logs, on the store of a sink", () => {
  it("give the same log records as the trace: by span, the records of its service, and by trace, all of them", () => {
    fc.assert(
      fc.property(fc.array(specArb, { minLength: 1, maxLength: 8 }), (specs) => {
        const store = openStore(":memory:");
        try {
          const { traces, logs } = exportsOf(specs);
          store.insert({ spans: spanRows(traces as never), logs: logRows(logs as never) });
          const now = T0 + 3_600_000;
          for (const traceId of new Set(specs.map((s) => hex(s.trace + 1, 32)))) {
            const detail = trace(store.db, traceId);
            const bodies = (link: ViewLink): readonly (string | null)[] => {
              const answer = logql(store.db, { sinceMs: link.from!, untilMs: link.to!, limit: 1000, query: link.logql! }, now);
              return answer.kind === "logs" ? answer.records.map((r) => r.body).sort() : [];
            };
            const startMs = Math.min(...detail.spans.map((s) => s.startMs));
            const endMs = Math.max(...detail.spans.map((s) => s.startMs + s.durationMs));
            expect(bodies(traceLogsLink({ traceId, startMs, durationMs: endMs - startMs }))).toEqual(detail.logs.map((l) => l.body).sort());
            for (const span of detail.spans) {
              const link = spanLogsLink(span);
              // The sink reads a window from its start, up to and not with its end.
              const own = detail.logs.filter((l) => l.service === span.service && l.timeMs >= link.from! && l.timeMs < link.to!).map((l) => l.body);
              expect(bodies(link)).toEqual(own.sort());
              // Each record of the span itself is in the answer.
              expect(own).toEqual(expect.arrayContaining(detail.logs.filter((l) => l.spanId === span.spanId).map((l) => l.body)));
            }
          }
          return true;
        } finally {
          store.close();
        }
      }),
      { seed: seedOf("otel-sink-ui/sink-correlations/trace-logs"), numRuns: 40 },
    );
  });
});
