import { embeddedProcess, lint, localDev, type Scenario } from "@mark1russell7/service";
import { startNodeContext } from "@mark1russell7/otel-ts/node/context";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SpanStatusCode } from "@opentelemetry/api";
import { LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";
import type { AlertNotification, AlertsView } from "./alerting.ts";
import { freePort, metrics } from "./fixtures.test-util.ts";
import { declare, PROFILES } from "./index.ts";

const ALERTING = {
  rules: [
    {
      id: "requests",
      title: "Requests of api",
      query: { language: "promql" as const, text: 'requests{service="api"}', rangeMs: 60_000, stepMs: 60_000 },
      condition: { op: ">=" as const, threshold: 5 },
      pendingMs: 0,
      severity: "minor" as const,
    },
  ],
  contactPoints: [{ name: "phone", kind: "ntfy", settings: { topic: "sink" } }],
  policy: { contactPoint: "phone" },
};

const s = (value: number) => ({ value, unit: "s" });
// A pod with the default grace of Kubernetes (30 s) and no preStop hook, as in the test of the declaration
const POD: Scenario = { platform: { "termination_grace@pod": s(30), "prestop_sleep@pod": s(0) }, probes: { readiness: s(30), liveness: s(30) } };

describe("the alerting worker of the service", () => {
  it("is a worker of the declaration only with a config, and its bounds fit the phases of each profile", () => {
    expect(declare({ port: 0, probePort: 0, profile: localDev, path: ":memory:" }).describe().transports.map((t) => t.name)).not.toContain("alerting");
    for (const profile of Object.values(PROFILES)) {
      const description = declare({ port: 0, probePort: 0, profile, path: ":memory:", alerting: ALERTING }).describe();
      expect(description.transports.map((t) => [t.kind, t.name])).toEqual([
        ["server", "http"],
        ["worker", "alerting"],
        ["worker", "retention"],
        ["worker", "shape-check"],
      ]);
      expect(lint(description, POD, []).filter((finding) => finding.verdict !== "holds")).toEqual([]);
    }
  });

  it("refuses a bad config at the declaration", () => {
    expect(() => declare({ port: 0, probePort: 0, profile: localDev, path: ":memory:", alerting: { rules: [{ ...ALERTING.rules[0]!, id: "a b" }] } })).toThrow(RangeError);
  });

  it("evaluates the rules on its loop, gives each notice, and answers GET /api/alerts", async () => {
    const port = await freePort();
    const now = Date.UTC(2026, 11, 21, 12);
    const notices: AlertNotification[] = [];
    const life = await declare({
      port,
      probePort: await freePort(),
      profile: localDev,
      path: ":memory:",
      now: () => now,
      alerting: ALERTING,
      alertEverySeconds: 0.05,
      onNotification: (notice) => void notices.push(notice),
    }).run({ process: embeddedProcess() });
    const url = (path: string) => `http://127.0.0.1:${port}${path}`;
    try {
      const sent = await fetch(url("/v1/metrics"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(metrics(now - 1000)) });
      expect(sent.status).toBe(200);
      const deadline = Date.now() + 10_000;
      const firing = () => notices.filter((n) => n.state === "alerting");
      while (firing().length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
      expect(firing().map((n) => [n.rule, n.cap.msgType, n.contactPoint, n.value])).toEqual([["requests", "alert", "phone", 7]]);
      // The loop can run before the export: then the rule sent the notice of no data, and its end.
      expect(notices.filter((n) => n.state !== "alerting").map((n) => [n.state, n.cap.msgType])).toEqual(
        notices.some((n) => n.state === "nodata") ? [["nodata", "alert"], ["normal", "cancel"]] : [],
      );
      const view = (await (await fetch(url("/api/alerts"))).json()) as AlertsView;
      expect(view.rules.map((r) => [r.rule.id, r.instances.map((i) => i.state)])).toEqual([["requests", ["alerting"]]]);
      expect(view.contactPoints).toEqual(ALERTING.contactPoints);
      // The loop can run before the export: then the history has the nodata state of the rule before the alerting state.
      const history = (await (await fetch(url("/api/events?name=otel_sink.alert.*&since=0"))).json()) as { eventName: string; body: string }[];
      expect(history.map((e) => [e.eventName, e.body])).toEqual(
        expect.arrayContaining([
          ["otel_sink.alert.notification", "Requests of api: firing (value 7)"],
          ["otel_sink.alert.state", "Requests of api: normal to alerting"],
        ]),
      );
    } finally {
      await life.shutdown("the test ended");
    }
    expect(await life.done).toBe(0);
    expect(life.errors).toEqual([]);
  });

  it("logs each failure of the loop with the trace of its tick span by default", async () => {
    // The context of a Node service, so the log record of a failure has the trace of its tick.
    const capture = captureTelemetry({ sdk: "external" });
    const otel = startNodeContext({
      serviceName: "otel-sink",
      spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })],
      loggerProvider: (resource) => new LoggerProvider({ resource, processors: [new SimpleLogRecordProcessor({ exporter: capture.logExporter })] }),
      env: {},
    });
    // After the start, a time that is not a number makes each tick throw.
    let broken = false;
    const now = () => (broken ? Number.NaN : Date.now());
    const life = await declare({ port: await freePort(), probePort: await freePort(), profile: localDev, path: ":memory:", now, alerting: ALERTING, alertEverySeconds: 0.05 }).run({
      process: embeddedProcess(),
    });
    broken = true;
    try {
      const deadline = Date.now() + 4000;
      const failures = async () => (await capture.logRecords()).filter((r) => String(r.body).startsWith("the alerting worker failed"));
      while ((await failures()).length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
      const [record] = await failures();
      expect(record?.severityText).toBe("ERROR");
      expect(record?.attributes["otel_sink.alert.failures"]).toBe(1);
      expect(record?.attributes["exception.type"]).toBe("RangeError");
      const ticks = (await capture.spans()).filter((span) => span.name === "otel_sink.alert.tick" && span.status.code === SpanStatusCode.ERROR);
      expect(ticks.map((span) => span.spanContext().traceId)).toContain(record?.spanContext?.traceId);
    } finally {
      await life.shutdown("the test ended");
      await otel.shutdown();
    }
  });
});
