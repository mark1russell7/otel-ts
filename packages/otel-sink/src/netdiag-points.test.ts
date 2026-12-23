/**
 * The estimators of `@mark1russell7/netdiag` in the sink: the delay, the jitter, the loss, the retransmission time-out
 * and the bandwidth of a path. They go out as OTLP metrics, and one read of `GET /api/points` gives them back. The names, the units and the attributes are a contract between two packages, so this test pins them.
 */
import { ExportResultCode } from "@opentelemetry/core";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import type { PushMetricExporter } from "@opentelemetry/sdk-metrics";
import { ESTIMATE_METER, ICMP_ECHO, PATH_CAPTURE, recordEstimates, target, type CapturedPacket, type Fact } from "@mark1russell7/netdiag";
import { startNodeContext, type NodeMeterProvider } from "@mark1russell7/otel-ts/node/context";
import { exportMeterProvider } from "@mark1russell7/otel-ts/node/export";
import { localDev } from "@mark1russell7/service";
import { describe, expect, it } from "vitest";
import type { PointView } from "./query.ts";
import { startSink } from "../test/sink.test-util.ts";

const HOST = "192.0.2.7";

const factOf = (kind: Pick<Fact, "kind" | "layer">, probe: string, value: unknown): Fact => ({
  id: "fact-1",
  kind: kind.kind,
  layer: kind.layer,
  subject: target(HOST),
  time: { start: 0, end: 1 },
  source: { probe, version: "1" },
  value,
});

/** Three replies to four echo requests */
const ECHO = factOf(ICMP_ECHO, "icmp.ping", { address: HOST, outcome: "reply", sent: 4, received: 3, rttMs: [10, 12, 11] });

const packet = (atMs: number, remote: boolean, rest: Partial<CapturedPacket>): CapturedPacket =>
  ({ number: 1, atMs, src: remote ? HOST : "192.0.2.1", dst: remote ? "192.0.2.1" : HOST, bytes: 1514, protocol: "tcp", flags: 0x10, ...rest }) as CapturedPacket;

/** One request and two frames of its answer, one after the other */
const CAPTURE = factOf(PATH_CAPTURE, "path.tshark", {
  address: HOST,
  device: "eth0",
  filter: `host ${HOST}`,
  outcome: "captured",
  epoch: "1700000000.0",
  packets: [
    packet(0, false, { seq: 1, ack: 1, payload: 100 }),
    packet(20, true, { seq: 1, ack: 101, ackRttMs: 20, payload: 1448 }),
    packet(20.125, true, { seq: 1449, ack: 101, payload: 1448 }),
  ],
});

describe("the estimates of netdiag in the sink", () => {
  it("go in through POST /v1/metrics and come out of GET /api/points, with their units and with no host", async () => {
    // The context starts before the sink, so the exporter comes when the port of the sink is known
    let exporter: OTLPMetricExporter | undefined;
    const late: PushMetricExporter = {
      export: (batch, done) => (exporter === undefined ? done({ code: ExportResultCode.FAILED }) : exporter.export(batch, done)),
      forceFlush: async () => exporter?.forceFlush(),
      shutdown: async () => exporter?.shutdown(),
    };
    let meters: NodeMeterProvider | undefined;
    const factory = exportMeterProvider({ env: {}, exporter: late });
    const telemetry = startNodeContext({ serviceName: "path-check", env: {}, ...(factory === undefined ? {} : { meterProvider: (resource) => (meters = factory(resource)) }) });
    // The program holds the context, so the sink in the same process starts none of its own.
    const { life, port } = await startSink({ profile: localDev, path: ":memory:" });
    const base = `http://127.0.0.1:${String(port)}`;
    exporter = new OTLPMetricExporter({ url: `${base}/v1/metrics` });
    try {
      recordEstimates(ECHO, "target");
      recordEstimates(CAPTURE, "target");
      await meters?.forceFlush();

      const text = await (await fetch(`${base}/api/points?name=netdiag.*`)).text();
      const points = JSON.parse(text) as PointView[];
      const byName = new Map(points.map((point) => [point.metric, point]));
      expect([...byName.keys()].sort()).toEqual(["netdiag.bandwidth", "netdiag.delay", "netdiag.delay.variation", "netdiag.jitter", "netdiag.loss", "netdiag.rto"]);
      expect(points).toHaveLength(6);
      expect(byName.get("netdiag.delay")).toMatchObject({
        service: "path-check",
        value: 0.011,
        attributes: { "netdiag.probe.id": "icmp.ping", "netdiag.role": "target", "network.type": "ipv4" },
        scope: { name: ESTIMATE_METER },
      });
      expect(byName.get("netdiag.loss")?.value).toBe(0.25);
      // the jitter of RFC 3550: the differences 2 ms and 1 ms, each with the gain 1/16
      expect(byName.get("netdiag.jitter")?.value).toBeCloseTo((0.125 + 0.875 / 16) / 1000, 12);
      expect(byName.get("netdiag.rto")).toMatchObject({ value: 1, attributes: { "netdiag.probe.id": "path.tshark" } });
      expect(byName.get("netdiag.bandwidth")?.value).toBe(96_896_000);

      const names = (await (await fetch(`${base}/api/names?of=metrics`)).json()) as { name: string; unit?: string }[];
      expect(Object.fromEntries(names.filter(({ name }) => name.startsWith("netdiag.")).map(({ name, unit }) => [name, unit]))).toEqual({
        "netdiag.bandwidth": "bit/s",
        "netdiag.delay": "s",
        "netdiag.delay.variation": "s",
        "netdiag.jitter": "s",
        "netdiag.loss": "1",
        "netdiag.rto": "s",
      });
      // the name of a host can be private
      expect(text).not.toContain(HOST);
    } finally {
      await telemetry.shutdown();
      await life.shutdown("the test ended");
    }
  });
});
