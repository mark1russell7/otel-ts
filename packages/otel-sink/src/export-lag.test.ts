import { localDev, embeddedProcess } from "@mark1russell7/service";
import { afterEach, describe, expect, it } from "vitest";
import { exportLag, MAX_LAG_SERVICES } from "./export-lag.ts";
import { freePort, logs, metrics, traces } from "./fixtures.test-util.ts";
import { declare } from "./index.ts";
import { SINK_METRICS } from "./metrics.ts";
import { logRows, pointRows, spanRows, type LogRow } from "./otlp.ts";

const NOW = Date.UTC(2026, 11, 6, 12);

const undo: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});

/** The rows of an export with two spans: the newest one ends `agoMs` before the time NOW */
const spansThatEnd = (agoMs: number): { spans: ReturnType<typeof spanRows> } => ({
  spans: spanRows(traces([{ trace: 1, span: 1, startMs: NOW - agoMs - 500, durationMs: 500 }, { trace: 1, span: 2, startMs: NOW - agoMs - 9000, durationMs: 10 }])),
});

describe("the tally of the lag of the exports", () => {
  it("measures from the end of the newest record, and keeps the longest lag", () => {
    const lag = exportLag();
    lag.note(spansThatEnd(4000), NOW);
    expect(lag.readings()).toEqual([{ service: "api", signal: "spans", lastMs: 4000, longestMs: 4000 }]);
    lag.note(spansThatEnd(100), NOW);
    expect(lag.readings()).toEqual([{ service: "api", signal: "spans", lastMs: 100, longestMs: 4000 }]);
  });

  it("has one reading for each signal, and a negative lag for a sender with its clock ahead", () => {
    const lag = exportLag();
    lag.note({ logs: logRows(logs([{ timeMs: NOW + 2000, severity: 9, body: "a" }])), points: pointRows(metrics(NOW - 1000)) }, NOW);
    expect(lag.readings()).toEqual([
      { service: "api", signal: "logs", lastMs: -2000, longestMs: -2000 },
      { service: "api", signal: "points", lastMs: 1000, longestMs: 1000 },
    ]);
  });

  it("keeps a bounded count of services, and still notes the services that it knows", () => {
    const lag = exportLag();
    const row = logRows(logs([{ timeMs: NOW - 10, severity: 9, body: "a" }]))[0] as LogRow;
    lag.note({ logs: Array.from({ length: MAX_LAG_SERVICES + 5 }, (_, i) => ({ ...row, service: `s${i}` })) }, NOW);
    expect(lag.readings()).toHaveLength(MAX_LAG_SERVICES);
    lag.note({ logs: [{ ...row, service: "s0" }, { ...row, service: "new" }] }, NOW + 90);
    expect(lag.readings()).toHaveLength(MAX_LAG_SERVICES);
    expect(lag.readings()[0]).toEqual({ service: "s0", signal: "logs", lastMs: 100, longestMs: 100 });
  });
});

describe("the metrics of the lag", () => {
  it("come from the exports that the receiver stores, not from a refused export", async () => {
    const port = await freePort();
    const life = await declare({ port, probePort: await freePort(), profile: localDev, path: ":memory:", now: () => NOW }).run({ process: embeddedProcess() });
    undo.push(async () => {
      await life.shutdown("the test ended");
    });
    const url = `http://127.0.0.1:${String(port)}`;
    const post = async (body: string): Promise<number> => (await fetch(`${url}/v1/traces`, { method: "POST", headers: { "content-type": "application/json" }, body })).status;
    const lags = async (): Promise<[string, number][]> => {
      const { readings } = (await (await fetch(`${url}/api/metrics`)).json()) as { readings: { series: string; value: number }[] };
      return readings.filter(({ series }) => series.startsWith("otel_sink.receive.")).map(({ series, value }) => [series, value]);
    };
    expect(await post("{")).toBe(400);
    expect(await lags()).toEqual([]);
    expect(await post(JSON.stringify(traces([{ trace: 1, span: 1, startMs: NOW - 3000, durationMs: 1000 }])))).toBe(200);
    const labels = `{otel_sink.receive.service="api",otel_sink.signal="spans"}`;
    expect(await lags()).toEqual([
      [`${SINK_METRICS.receiveLag}${labels}`, 2],
      [`${SINK_METRICS.receiveLagLongest}${labels}`, 2],
    ]);
  });
});
