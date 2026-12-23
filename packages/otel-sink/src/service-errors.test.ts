/** The errors of the service of the command `otel-sink`: the line for the person at the terminal, and the log record */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { localDev, type LifecycleEvent } from "@mark1russell7/service";
import { startNodeContext } from "@mark1russell7/otel-ts/node/context";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { createPrinter } from "@mark1russell7/text/print";
import { SpanStatusCode } from "@opentelemetry/api";
import { LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { afterEach, describe, expect, it } from "vitest";
import { startSink } from "../test/sink.test-util.ts";
import { causeLine, serviceErrors } from "./service-errors.ts";

const undo: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const each of undo.splice(0).reverse()) await each();
});

const folderOf = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "otel-sink-errors-"));
  undo.push(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
};

/** This function gives the port of a server that holds it until the end of the test. */
const heldPort = async (): Promise<number> => {
  const holder = createServer();
  await new Promise<void>((resolve, reject) => {
    holder.once("error", reject);
    holder.listen(0, () => resolve());
  });
  undo.push(() => new Promise((resolve) => holder.close(resolve)));
  return (holder.address() as AddressInfo).port;
};

interface Ended {
  readonly code: number | null;
  readonly out: string;
  readonly err: string;
}

/**
 * This function starts the command `otel-sink` with its files in `folder`, and waits for its end. Node.js 22 writes a
 * warning about SQLite to the standard error. `NODE_NO_WARNINGS` stops it, so the test sees only the text of the command.
 */
const endOf = (folder: string, env: Readonly<Record<string, string>>): Promise<Ended> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("./main.ts", import.meta.url))], {
      env: { PATH: process.env["PATH"] ?? "", HOME: folder, USERPROFILE: folder, XDG_STATE_HOME: folder, SINK_DB: join(folder, "sink.db"), PORT: "0", PROBE_PORT: "0", NODE_NO_WARNINGS: "1", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    undo.push(() => void child.kill("SIGKILL"));
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => (out += text));
    child.stderr.setEncoding("utf8").on("data", (text: string) => (err += text));
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, out, err }));
  });

interface LogRow {
  readonly service: string;
  readonly body: string;
  readonly traceId: string | null;
  readonly spanId: string | null;
}

describe("the command otel-sink when its service fails", () => {
  // A bug class: the command ended with the code 1 and no text, so a person did not know that the port was taken.
  it.each(["PORT", "PROBE_PORT"])("writes one line with the cause to the standard error when another server holds %s", { timeout: 60_000 }, async (name) => {
    const taken = await heldPort();
    const ended = await endOf(folderOf(), { [name]: String(taken) });
    expect(ended.err).toMatch(new RegExp(`^FAIL otel-sink: the startup failed: listen EADDRINUSE: address already in use [^\\n]*:${String(taken)}\\n$`));
    expect(ended).toMatchObject({ code: 1, out: "" });
  });

  it("sends the cause as a log record in the trace of a failed span", { timeout: 60_000 }, async () => {
    const receiver = await startSink({ profile: localDev, path: ":memory:" });
    undo.push(() => receiver.life.shutdown("the test ended"));
    const base = `http://127.0.0.1:${String(receiver.port)}`;
    const taken = await heldPort();
    const ended = await endOf(folderOf(), { PORT: String(taken), OTEL_EXPORTER_OTLP_ENDPOINT: base });
    expect(ended.code).toBe(1);
    const logs = (await (await fetch(`${base}/api/logs?severity=17`)).json()) as LogRow[];
    expect(logs).toHaveLength(1);
    const [log] = logs;
    expect(log).toMatchObject({ service: "otel-sink", body: expect.stringMatching(new RegExp(`^the startup failed: .*EADDRINUSE.*:${String(taken)}$`)) as string });
    const { spans } = (await (await fetch(`${base}/api/trace?id=${String(log?.traceId)}`)).json()) as { spans: { spanId: string; name: string }[] };
    expect(spans).toMatchObject([{ spanId: log?.spanId, name: "otel_sink.service.error" }]);
  });

  it("gives no full path of a file that it cannot write", { timeout: 60_000 }, async () => {
    const folder = folderOf();
    // A folder in the place of the file: SQLite and Node.js then cannot open it, also as root
    mkdirSync(join(folder, ".otel-sink", "otel-sink.json"), { recursive: true });
    const ended = await endOf(folder, {});
    expect(ended.code).toBe(1);
    expect(ended.err).toMatch(/^FAIL otel-sink: the startup failed: [^\n]*otel-sink\.json[^\n]*\n$/);
    expect(ended.err).not.toContain(folder);
  });
});

describe("serviceErrors", () => {
  const event = (fields: Partial<LifecycleEvent>): LifecycleEvent => ({ at: 0, machine: "exit", instance: "otel-sink", from: "running", to: "running", on: "error", ...fields });

  it("reports each error of the service, and no other event", async () => {
    const capture = captureTelemetry({ sdk: "external" });
    const otel = startNodeContext({
      serviceName: "otel-sink",
      spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })],
      loggerProvider: (resource) => new LoggerProvider({ resource, processors: [new SimpleLogRecordProcessor({ exporter: capture.logExporter })] }),
      env: {},
    });
    undo.push(() => otel.shutdown());
    let text = "";
    const sink = { write: (part: string) => (text += part) };
    const record = serviceErrors(createPrinter({ out: { write: () => expect.unreachable("the line goes to err") }, err: sink }));
    record(event({ to: "stopping", on: "startup.fail", detail: "the startup failed: a" }));
    record(event({ machine: "drain", detail: "b" }));
    expect(text).toBe("");
    record(event({ detail: "the phase drain failed: c" }));
    record(event({ detail: "the phase drain failed: d" }));
    expect(text).toBe("FAIL otel-sink: the phase drain failed: c\nFAIL otel-sink: the phase drain failed: d\n");
    const records = await capture.logRecords();
    expect(records.map((each) => [each.severityText, each.body])).toEqual([
      ["ERROR", "the phase drain failed: c"],
      ["ERROR", "the phase drain failed: d"],
    ]);
    const spans = await capture.spans();
    expect(spans.map((span) => [span.name, span.status.code])).toEqual([
      ["otel_sink.service.error", SpanStatusCode.ERROR],
      ["otel_sink.service.error", SpanStatusCode.ERROR],
    ]);
    expect(records.map((each) => each.spanContext?.spanId)).toEqual(spans.map((span) => span.spanContext().spanId));
  });

  it("gives no secret in the line and in the record", async () => {
    const capture = captureTelemetry();
    undo.push(capture.register());
    // A made-up token with the shape of a token of GitHub, in two parts
    const token = `ghp_${"a1B2c3D4e5F6".repeat(3)}`;
    let text = "";
    serviceErrors(createPrinter({ out: { write: (part: string) => (text += part) } }))(event({ detail: `the startup failed: bad token ${token}` }));
    expect(text).toMatch(/^FAIL otel-sink: the startup failed: bad token /);
    const [record] = await capture.logRecords();
    expect(`${text}${String(record?.body)}${JSON.stringify(record?.attributes)}`).not.toContain(token);
  });
});

describe("causeLine", () => {
  it.each([
    ["listen EADDRINUSE: address already in use 127.0.0.1:4318", "listen EADDRINUSE: address already in use 127.0.0.1:4318"],
    ["listen EADDRINUSE: address already in use :::4318", "listen EADDRINUSE: address already in use :::4318"],
    ["EACCES: permission denied, open '/srv/one two/sink.db'", "EACCES: permission denied, open 'sink.db'"],
    ["EPERM: rename 'C:\\Data\\a b\\x.tmp' -> 'C:\\Data\\a b\\x.json'", "EPERM: rename 'x.tmp' -> 'x.json'"],
    ["The recovery of /srv/data/sink.db is not complete.", "The recovery of sink.db is not complete."],
    ["Cannot find module file:///srv/app/deliver.js", "Cannot find module deliver.js"],
    ["the answer of http://127.0.0.1:4318/api/health and/or 1/2", "the answer of http://127.0.0.1:4318/api/health and/or 1/2"],
    [`EACCES: permission denied, mkdir '/home/${"alex"}'`, "EACCES: permission denied, mkdir '<user>'"],
    ["two\n  lines", "two lines"],
  ])("%j gives %j", (text, line) => {
    expect(causeLine(text)).toBe(line);
  });
});
