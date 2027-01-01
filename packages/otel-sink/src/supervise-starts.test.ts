/**
 * The starts of the sink under its supervisor: when the supervisor says that the sink is ready, and when it gives up.
 *
 * A bug class: the store refused its retention rules, and the sink stopped at each start. The supervisor wrote "ready"
 * 1 ms after each start, 1,629 times in sequence, and the user service stayed active.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeHost, type FakeHost } from "@mark1russell7/service/testing";
import { metrics } from "@opentelemetry/api";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SINK_ENTRY, hostOf, startSupervisor, type StartedSupervisor } from "../test/supervisor.test-util.ts";
import { FAILED_STARTS, START_METRIC, sinkGroupSpec } from "./supervise.ts";

const undo: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const each of undo.splice(0).reverse()) await each();
});

const LOG = "/home/example/.otel-sink/logs/sink.log";
const ENV = "/home/example/.otel-sink/sink.env";
const PORT = 4318;
const url = (port: number): string => `http://127.0.0.1:${port}/api/health`;

/** This function gives the count of the lines of the log that say that the sink is ready. */
const readyLines = (log: string): number => log.split("\n").filter((line) => line.includes("sink is ready")).length;

const logOf = (host: FakeHost): string => host.text(LOG) ?? "";

/** This function starts the supervisor on a fake host. */
const supervised = async (host: FakeHost, failedStarts?: number): Promise<StartedSupervisor> => {
  host.polite = true;
  const started = await startSupervisor({ program: "/usr/bin/node", entry: "/opt/main.js", envFile: ENV, port: PORT, failedStarts }, host.ports);
  undo.push(() => started.life.shutdown("the test ended"));
  return started;
};

/** This function waits for the child of a start, and gives it. The clock moves past the longest wait of the backoff. */
const childOf = async (host: FakeHost, start: number): Promise<FakeHost["children"][number]> => {
  for (let tries = 0; host.children.length < start && tries < 20; tries += 1) {
    await host.settle();
    if (host.children.length < start) await host.clock.advance(60_000);
  }
  const child = host.children[start - 1];
  if (child === undefined) throw new Error(`the supervisor made ${host.children.length} starts, not ${start}`);
  return child;
};

/** This function makes the API of a port answer with the process ID of a sink. */
const answers = (host: FakeHost, port: number, pid: number | null): void => {
  host.http.set(url(port), 200);
  host.bodies.set(url(port), JSON.stringify({ pid, version: "1.0.0" }));
};

/** This function lets the probe of the group ask again. */
const probeAgain = async (host: FakeHost): Promise<void> => {
  await host.clock.advance(300);
  await host.settle();
};

describe("the supervisor of a sink that does not start", () => {
  it(`ends with the exit code 1 after ${FAILED_STARTS} failed starts, and its log has no ready line`, async () => {
    const host = fakeHost({ homeDir: "/home/example", files: { [ENV]: "" } });
    const { life, err } = await supervised(host);
    for (let start = 1; start <= FAILED_STARTS; start += 1) {
      expect(life.state).toBe("running");
      (await childOf(host, start)).exit(1);
    }
    expect(await life.done).toBe(1);
    expect(host.children).toHaveLength(FAILED_STARTS);
    const cause = `the sink was not ready in ${FAILED_STARTS} starts in sequence, and the last start ended with the code 1`;
    expect(err()).toContain(cause);
    expect(logOf(host)).toContain(cause);
    expect(readyLines(logOf(host))).toBe(0);
  });

  it("counts only failed starts in sequence: a ready start sets the count to 0", async () => {
    const host = fakeHost({ homeDir: "/home/example", files: { [ENV]: "" } });
    const { life } = await supervised(host, 2);
    (await childOf(host, 1)).exit(1);
    const second = await childOf(host, 2);
    answers(host, PORT, second.pid);
    await probeAgain(host);
    expect(readyLines(logOf(host))).toBe(1);
    host.http.clear();
    // The end of a ready sink is not a failed start.
    second.exit(1);
    (await childOf(host, 3)).exit(1);
    await childOf(host, 4);
    expect(life.state).toBe("running");
    host.children[3]?.exit(1);
    expect(await life.done).toBe(1);
  });

  it("ends with the exit code 0 when a person stops it during a start", async () => {
    const host = fakeHost({ homeDir: "/home/example", files: { [ENV]: "" } });
    const { life } = await supervised(host, 1);
    await childOf(host, 1);
    expect(await life.shutdown("a person stops the service")).toBe(0);
  });

  it("refuses a count of failed starts that is not a whole number of 1 or more", async () => {
    for (const count of [0, -1, 1.5, Number.NaN]) await expect(startSupervisor({ program: "/usr/bin/node", entry: "/opt/main.js", port: PORT, failedStarts: count }, fakeHost().ports)).rejects.toThrow(/failedStarts/);
  });
});

describe("the ready line of the supervisor", () => {
  it("comes one time, after the API of the sink answers", async () => {
    const host = fakeHost({ homeDir: "/home/example", files: { [ENV]: "" } });
    await supervised(host);
    const child = await childOf(host, 1);
    await probeAgain(host);
    await probeAgain(host);
    expect(readyLines(logOf(host))).toBe(0);
    answers(host, PORT, child.pid);
    await probeAgain(host);
    await probeAgain(host);
    expect(readyLines(logOf(host))).toBe(1);
  });

  it("does not come when another sink answers on the port", async () => {
    const host = fakeHost({ homeDir: "/home/example", files: { [ENV]: "" } });
    await supervised(host);
    const child = await childOf(host, 1);
    answers(host, PORT, (child.pid ?? 0) + 1000);
    await probeAgain(host);
    expect(readyLines(logOf(host))).toBe(0);
  });

  it("ends with a cause that names the port for PORT=0, and it does not wait for the failed starts", async () => {
    const host = fakeHost({ homeDir: "/home/example", files: { [ENV]: "PORT=0\n" } });
    const { life, err } = await supervised(host);
    await childOf(host, 1);
    await probeAgain(host);
    expect(await life.done).toBe(1);
    expect(host.children).toHaveLength(1);
    expect(err()).toContain("the sink has PORT=0, and its supervisor needs a fixed port");
    expect(readyLines(logOf(host))).toBe(0);
  });

  it("gives a start more time after a start that was not ready in its time", () => {
    const [program] = sinkGroupSpec({ program: "/usr/bin/node", entry: "/opt/main.js", port: PORT }, fakeHost().ports).programs;
    expect(program?.ready).toMatchObject({ within: { value: 300, unit: "s" }, grow: { factor: 2, cap: { value: 3600, unit: "s" } } });
  });

  it("counts each start by its outcome", async () => {
    const capture = captureTelemetry();
    metrics.setGlobalMeterProvider(capture.meterProvider);
    undo.push(() => capture.shutdown(), () => metrics.disable());
    const host = fakeHost({ homeDir: "/home/example", files: { [ENV]: "" } });
    await supervised(host);
    (await childOf(host, 1)).exit(1);
    (await childOf(host, 2)).exit(1);
    answers(host, PORT, (await childOf(host, 3)).pid);
    await probeAgain(host);
    await probeAgain(host);
    const { resourceMetrics } = await capture.metricReader.collect();
    const counted: Record<string, unknown> = {};
    for (const metric of resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics))
      if (metric.descriptor.name === START_METRIC) for (const point of metric.dataPoints) counted[String(point.attributes["otel_sink.start.outcome"])] = point.value;
    expect(counted).toEqual({ failed: 2, ready: 1 });
  });

  it("reads the port of the env file at each start", async () => {
    const host = fakeHost({ homeDir: "/home/example", files: { [ENV]: "PORT=4318\n" } });
    await supervised(host);
    const first = await childOf(host, 1);
    host.files.set(ENV, "PORT=4400\n");
    first.exit(1);
    const second = await childOf(host, 2);
    answers(host, 4400, second.pid);
    await probeAgain(host);
    expect(readyLines(logOf(host))).toBe(1);
  });
});

describe("the supervisor of the real program", () => {
  const folderOf = (): string => {
    const folder = mkdtempSync(join(tmpdir(), "otel-sink-supervise-"));
    undo.push(() => rmSync(folder, { recursive: true, force: true }));
    return folder;
  };
  const sinkLog = (folder: string): string => readFileSync(join(folder, ".otel-sink", "logs", "sink.log"), "utf8");
  const program = { program: process.execPath, entry: SINK_ENTRY, port: PORT };

  it("ends with the exit code 1 and no ready line when the store refuses the rules", { timeout: 60_000 }, async () => {
    const folder = folderOf();
    const rules = join(folder, "retention.json");
    writeFileSync(rules, JSON.stringify({ spans: { maxAgeMs: 86_400_000, maxBytes: 4 * 1024 ** 3 } }));
    const { life, err } = await startSupervisor({ ...program, failedStarts: 2 }, hostOf(folder, { SINK_RETENTION: rules }));
    undo.push(() => life.shutdown("the test ended"));
    expect(await life.done).toBe(1);
    expect(err()).toContain("the sink was not ready in 2 starts in sequence");
    const log = sinkLog(folder);
    expect(log).toContain("more than the hard limit");
    expect(readyLines(log)).toBe(0);
  });

  it("writes one ready line after the port of a sink with good rules answers", { timeout: 60_000 }, async () => {
    const folder = folderOf();
    const rules = join(folder, "retention.json");
    writeFileSync(rules, JSON.stringify({ spans: { maxAgeMs: 86_400_000, maxBytes: 256 * 1024 ** 2 } }));
    const { life } = await startSupervisor(program, hostOf(folder, { SINK_RETENTION: rules }));
    undo.push(() => life.shutdown("the test ended"));
    await vi.waitFor(() => expect(readyLines(sinkLog(folder))).toBe(1), { timeout: 30_000, interval: 50 });
    const log = sinkLog(folder);
    expect(log.indexOf("sink is ready")).toBeGreaterThan(log.indexOf("server 2 listens on the port"));
    expect(log.indexOf("server 2 listens on the port")).toBeGreaterThan(-1);
    expect(await life.shutdown("the test ended")).toBe(0);
    expect(readyLines(sinkLog(folder))).toBe(1);
  });
});
