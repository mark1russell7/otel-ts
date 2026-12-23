import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { embeddedProcess, localDev } from "@mark1russell7/service";
import { openDatabase } from "@mark1russell7/sqlite";
import { describe, expect, it } from "vitest";
import { freePort, traces } from "./fixtures.test-util.ts";
import { declare } from "./index.ts";
import { createIntake } from "./intake.ts";
import { SINK_METRICS, sinkMetrics } from "./metrics.ts";
import { DEFAULT_RETENTION } from "./retention.ts";
import { openStore } from "./store.ts";

const T0 = Date.UTC(2026, 11, 1, 12);

describe("the counts of the intake", () => {
  it("counts each export of the receiver one time by its outcome, and the received bytes of the stored exports only", async () => {
    const folder = mkdtempSync(join(tmpdir(), "sink-intake-"));
    const path = join(folder, "sink.db");
    const [port, probePort] = [await freePort(), await freePort()];
    const life = await declare({ port, probePort, profile: localDev, path }).run({ process: embeddedProcess() });
    const url = `http://127.0.0.1:${port}`;
    const post = async (route: string, body: string | Uint8Array, headers: Record<string, string> = {}): Promise<number> => {
      const answer = await fetch(`${url}${route}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
      await answer.arrayBuffer();
      return answer.status;
    };
    const intakeValues = async (): Promise<Record<string, number>> => {
      const { readings } = (await (await fetch(`${url}/api/metrics`)).json()) as { readings: { series: string; value: number }[] };
      return Object.fromEntries(readings.filter((each) => each.series.startsWith("otel_sink.intake.") && each.value > 0).map((each) => [each.series, each.value]));
    };
    const body = JSON.stringify(traces([{ trace: 1, span: 1, startMs: Date.now(), durationMs: 1 }]));
    const packed = gzipSync(body);
    try {
      expect(await intakeValues()).toEqual({});
      expect(await post("/v1/traces", body)).toBe(200);
      expect(await post("/v1/traces", packed, { "content-encoding": "gzip" })).toBe(200);
      expect(await post("/v1/traces", "{")).toBe(400);
      expect(await post("/v1/logs", body, { "content-type": "text/plain" })).toBe(415);
      const db = openDatabase(path, { busyTimeoutMs: 5000 });
      db.exec("DROP TABLE spans");
      db.close();
      expect(await post("/v1/traces", body)).toBeGreaterThanOrEqual(500);
      expect(await intakeValues()).toEqual({
        'otel_sink.intake.exports{otel_sink.intake.outcome="stored",otel_sink.signal="spans"}': 2,
        'otel_sink.intake.exports{otel_sink.intake.outcome="refused",otel_sink.signal="spans"}': 1,
        'otel_sink.intake.exports{otel_sink.intake.outcome="failed",otel_sink.signal="spans"}': 1,
        'otel_sink.intake.exports{otel_sink.intake.outcome="refused",otel_sink.signal="logs"}': 1,
        'otel_sink.intake.body.size{otel_sink.signal="spans"}': Buffer.byteLength(body) + packed.length,
      });
    } finally {
      await life.shutdown();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("gives each count as a series of the metrics, and a reading holds no later export", async () => {
    const store = openStore(":memory:", { rules: DEFAULT_RETENTION });
    const intake = createIntake();
    try {
      intake.stored("spans", 100);
      intake.stored("spans", 50);
      intake.lost("points", "refused");
      const before = intake.counts();
      const { readings, errors } = await sinkMetrics(() => store, () => T0, undefined, undefined, undefined, () => intake.counts()).readings(T0);
      const value = (series: string): number | undefined => readings.find((reading) => reading.series === series)?.value;
      expect(errors).toBe(0);
      expect(value(`${SINK_METRICS.intakeExports}{otel_sink.intake.outcome="stored",otel_sink.signal="spans"}`)).toBe(2);
      expect(value(`${SINK_METRICS.intakeExports}{otel_sink.intake.outcome="refused",otel_sink.signal="points"}`)).toBe(1);
      expect(value(`${SINK_METRICS.intakeBodySize}{otel_sink.signal="spans"}`)).toBe(150);
      intake.stored("spans", 1);
      expect(before.spans).toEqual({ stored: 2, refused: 0, failed: 0, bytes: 150 });
    } finally {
      store.close();
    }
  });
});
