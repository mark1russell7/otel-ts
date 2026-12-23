// The silences that a person adds at run time: the body of a write, the table, the engine that reads it, the routes with
// their request hook and their spans, and the command otel-sink with the files of SINK_SILENCES and SINK_ALERT_DELIVERY.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startNodeContext } from "@mark1russell7/otel-ts/node/context";
import { sha256Hex } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { embeddedProcess, localDev } from "@mark1russell7/service";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { SpanKind } from "@opentelemetry/api";
import { describe, expect, it } from "vitest";
import { ALERT_NOTIFICATION_EVENT, alertDeliveryOf, alertEngine, type AlertingConfig, type AlertNotification, type AlertsView, type ContactPoint } from "./index.ts";
import { freePort, startCommand, stopCommand } from "./fixtures.test-util.ts";
import { declare, SILENCE_REFUSAL_ATTRIBUTE, silenceWritersProblems, tokenSilenceWriter, type SilenceWritersConfig } from "./index.ts";
import type { PointRow } from "./otlp.ts";
import { events } from "./query.ts";
import { addSilence, endSilence, MAX_SILENCE_MS, MAX_SILENCES, readSilence, SILENCE_KEEP_MS, SilencesFullError, storedSilences, type SilenceInput } from "./silences.ts";
import { openStore } from "./store.ts";

const T0 = 1_700_000_000_000;
const MIN = 60_000;
const API = { label: "service", op: "=", value: "api" } as const;
const INPUT: SilenceInput = { matchers: [API], startsMs: T0, endsMs: T0 + 5 * MIN };

const CONFIG: AlertingConfig = {
  rules: [{ id: "queue-deep", title: "The queue is deep", query: { language: "promql", text: "queue_depth", rangeMs: MIN, stepMs: MIN }, condition: { op: ">", threshold: 5 }, pendingMs: 0 }],
  contactPoints: [{ name: "phone", kind: "ntfy", settings: { topic: "sink" } }],
  policy: { contactPoint: "phone" },
};
const depth = (atMs: number): PointRow => ({ timeNs: BigInt(atMs) * 1_000_000n, service: "api", metric: "queue_depth", attributes: "{}", value: 10, histogram: null });

describe("the body of a write of a silence", () => {
  it("gives the silence, which starts at the time of the write by default", () => {
    expect(readSilence({ matchers: [{ ...API, more: 1 }], endsMs: T0 + MIN, comment: " a move " }, T0)).toEqual({ silence: { matchers: [API], startsMs: T0, endsMs: T0 + MIN, comment: "a move" } });
  });

  it.each([
    ["no object", [], /JSON object/],
    ["no matcher, which stops each notice", { matchers: [], endsMs: T0 + MIN }, /1 to 32/],
    ["a matcher with no label", { matchers: [{ ...API, label: "" }], endsMs: T0 + MIN }, /1 to 32/],
    ["an unknown operator", { matchers: [{ ...API, op: "~" }], endsMs: T0 + MIN }, /1 to 32/],
    ["a bad pattern", { matchers: [{ ...API, op: "=~", value: "(" }], endsMs: T0 + MIN }, /^matchers: /],
    ["no end", { matchers: [API] }, /^endsMs must be a time/],
    ["an end in the past", { matchers: [API], startsMs: T0 - MIN, endsMs: T0 }, /after the time of the write/],
    ["an end before the start", { matchers: [API], startsMs: T0 + 2 * MIN, endsMs: T0 + MIN }, /after startsMs/],
    ["a time of more than 366 days", { matchers: [API], endsMs: T0 + MAX_SILENCE_MS + 1 }, /366 days/],
    ["a long comment", { matchers: [API], endsMs: T0 + MIN, comment: "x".repeat(1001) }, /^comment/],
    ["a field of another name", { matchers: [API], endsMs: T0 + MIN, createdBy: "mallory" }, /^createdBy is not a field/],
  ])("refuses %s", (_name, body, problem) => {
    const read = readSilence(body, T0);
    expect("problems" in read ? read.problems : []).toEqual([expect.stringMatching(problem)]);
  });
});

describe("the table of the silences", () => {
  it("keeps an ended silence for its record, and an add removes it after 30 days", () => {
    const { db, close } = openStore(":memory:");
    try {
      const one = addSilence(db, INPUT, "ana", T0);
      expect(storedSilences(db, T0)).toEqual([one]);
      expect(endSilence(db, one.id, T0 + MIN)).toBe(true);
      // A second end changes nothing, also not the time of the end.
      expect(endSilence(db, one.id, T0 + 2 * MIN)).toBe(true);
      expect(endSilence(db, "another", T0)).toBe(false);
      expect(storedSilences(db, T0)).toEqual([{ ...one, endsMs: T0 + MIN }]);
      expect(storedSilences(db, T0 + MIN)).toEqual([]);
      const late = T0 + MIN + SILENCE_KEEP_MS;
      const two = addSilence(db, { ...INPUT, startsMs: late, endsMs: late + MIN }, "ana", late);
      expect(storedSilences(db, 0)).toEqual([two]);
      // A silence that did not start gets no time at all.
      const later = addSilence(db, { ...INPUT, startsMs: late + MIN, endsMs: late + 2 * MIN }, "ana", late);
      endSilence(db, later.id, late + 1);
      expect(storedSilences(db, 0).find((s) => s.id === later.id)).toMatchObject({ startsMs: late + 1, endsMs: late + 1 });
    } finally {
      close();
    }
  });

  it("refuses a silence past the limit of the silences that did not end", () => {
    const { db, close } = openStore(":memory:");
    try {
      const insert = db.prepare("INSERT INTO silences (id, matchers, starts_ms, ends_ms, comment, created_by, created_ms) VALUES (?, '[]', 0, ?, NULL, 'ana', 0)");
      for (let i = 0; i < MAX_SILENCES; i++) insert.run(`s${i}`, T0 + MIN);
      expect(() => addSilence(db, INPUT, "ana", T0)).toThrow(SilencesFullError);
      endSilence(db, "s0", T0);
      expect(addSilence(db, INPUT, "ana", T0).createdBy).toBe("ana");
    } finally {
      close();
    }
  });
});

describe("the alert engine with a silence of the store", () => {
  it("sends no notice while the silence holds, also after a restart, and sends the alert after its end", async () => {
    const store = openStore(":memory:");
    const sent: [number, string, ContactPoint][] = [];
    const engineOf = () => alertEngine(CONFIG, () => store, { onNotification: (n: AlertNotification, { contactPoint }) => void sent.push([n.atMs - T0, n.cap.msgType, contactPoint]) });
    try {
      store.insert({ points: [depth(T0)] });
      const silence = addSilence(store.db, { ...INPUT, matchers: [{ label: "service", op: "=~", value: "a.*" }] }, "ana", T0);
      const engine = engineOf();
      await engine.tick(T0 + 1000);
      expect(sent).toEqual([]);
      expect(engine.view(T0 + 1000)).toMatchObject({ rules: [{ instances: [{ state: "alerting", silencedBy: [silence.id] }] }], silences: [{ id: silence.id, active: true, createdBy: "ana" }] });
      endSilence(store.db, silence.id, T0 + 2000);
      await engine.tick(T0 + 3000);
      expect(sent).toEqual([[3000, "alert", CONFIG.contactPoints?.[0]]]);
      expect(engine.view(T0 + 3000).silences).toMatchObject([{ id: silence.id, active: false }]);
      expect(engine.view(T0 + 2000 + 7 * 24 * 60 * MIN).silences).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("records the delivery none for a notice of an engine with no delivery function", async () => {
    const store = openStore(":memory:");
    try {
      store.insert({ points: [depth(T0)] });
      await alertEngine(CONFIG, () => store).tick(T0 + 1000);
      expect(events(store.db, { name: ALERT_NOTIFICATION_EVENT, sinceMs: 0, limit: 10 }).map((e) => e.attributes["otel_sink.alert.delivery"])).toEqual(["none"]);
    } finally {
      store.close();
    }
  });
});

const ANA = "ana-token-of-the-test";
const BOT = "bot-token-of-the-test";
const WRITERS: SilenceWritersConfig = {
  writers: [
    { id: "ana", tokenSha256: sha256Hex(ANA) },
    { id: "deploy-bot", tokenSha256: sha256Hex(BOT), actions: ["add"] },
  ],
};

/** This function sends one write of a silence. */
const write = (port: number, method: string, path: string, token?: string, body?: unknown, type = "application/json"): Promise<Response> =>
  fetch(`http://127.0.0.1:${String(port)}/api/alerts/silences${path}`, {
    method,
    headers: { ...(token === undefined ? {} : { authorization: `Bearer ${token}` }), "content-type": type },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });

describe("the routes of the silences", () => {
  it("adds and ends a silence for a principal of the hook, and puts the action, the principal and the refusal on the span", async () => {
    const capture = captureTelemetry({ sdk: "external" });
    const telemetry = startNodeContext({ serviceName: "otel-sink", env: {}, spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })] });
    const port = await freePort();
    const life = await declare({ port, probePort: await freePort(), profile: localDev, path: ":memory:", now: () => T0, alerting: CONFIG, silenceWriter: tokenSilenceWriter(WRITERS) }).run({ process: embeddedProcess() });
    try {
      const body = { matchers: [API], endsMs: T0 + MIN };
      const added = await write(port, "POST", "", BOT, body);
      expect(added.status).toBe(200);
      const silence = (await added.json()) as { id: string };
      expect(silence).toEqual({ id: expect.any(String), matchers: [API], startsMs: T0, endsMs: T0 + MIN, createdBy: "deploy-bot", createdMs: T0 });
      expect((await write(port, "DELETE", `/${silence.id}`, BOT)).status).toBe(403);
      expect((await write(port, "POST", "", undefined, body)).status).toBe(403);
      expect((await write(port, "POST", "", ANA, { matchers: [] })).status).toBe(400);
      expect((await write(port, "POST", "", ANA, "{")).status).toBe(400);
      expect((await write(port, "POST", "", ANA, body, "text/plain")).status).toBe(415);
      expect((await write(port, "POST", "", ANA, { ...body, comment: "x".repeat(70_000) })).status).toBe(413);
      expect((await write(port, "DELETE", "/no-such-id", ANA)).status).toBe(404);
      const view = async (): Promise<AlertsView> => (await (await fetch(`http://127.0.0.1:${String(port)}/api/alerts`)).json()) as AlertsView;
      expect((await view()).silences).toEqual([{ ...silence, active: true }]);
      expect((await write(port, "DELETE", `/${silence.id}`, ANA)).status).toBe(200);
      expect((await view()).silences).toMatchObject([{ id: silence.id, active: false, endsMs: T0 }]);
      const spans = await capture.spans();
      const server = spans.filter((span) => span.kind === SpanKind.SERVER && span.name.includes("silences"));
      expect(server.slice(0, 3).map((span) => [span.name, span.attributes["otel_sink.silence.action"], span.attributes["enduser.id"], span.attributes[SILENCE_REFUSAL_ATTRIBUTE]])).toEqual([
        ["POST /api/alerts/silences", "add", "deploy-bot", undefined],
        ["DELETE /api/alerts/silences/{id}", "end", undefined, "action"],
        ["POST /api/alerts/silences", "add", undefined, "no_token"],
      ]);
      const insert = spans.find((span) => span.name === "INSERT silences" && span.attributes["otel_sink.silence.id"] === silence.id);
      expect(insert?.attributes["db.collection.name"]).toBe("silences");
      expect(insert?.spanContext().traceId).toBe(server[0]?.spanContext().traceId);
      expect(JSON.stringify(server.map((span) => span.attributes))).not.toContain(BOT);
    } finally {
      await life.shutdown("the test ended");
      await telemetry.shutdown();
    }
  });

  it("refuses each write with no hook, and an add to a sink with no alert rule", async () => {
    const status = async (options: Partial<Parameters<typeof declare>[0]>): Promise<number> => {
      const port = await freePort();
      const life = await declare({ port, probePort: await freePort(), profile: localDev, path: ":memory:", now: () => T0, ...options }).run({ process: embeddedProcess() });
      try {
        return (await write(port, "POST", "", ANA, { matchers: [API], endsMs: T0 + MIN })).status;
      } finally {
        await life.shutdown("the test ended");
      }
    };
    expect(await status({ alerting: CONFIG })).toBe(403);
    expect(await status({ silenceWriter: tokenSilenceWriter(WRITERS) })).toBe(409);
  });

  it("names the actions of a silence in the problems of the writers", () => {
    expect(silenceWritersProblems({ writers: [{ ...WRITERS.writers[0], actions: ["delete"] }] })).toEqual(["writers[0]: actions must be a list of add, end"]);
    expect(() => tokenSilenceWriter({ writers: [] })).toThrow(/the writers of the silences have problems/);
  });
});

describe("the module of the delivery", () => {
  it("refuses a relative path, and a module with no function as its default export", () => {
    expect(() => alertDeliveryOf("./delivery.mjs")).toThrow(/absolute path/);
    expect(() => alertDeliveryOf("node:path/posix")).toThrow(/function as its default export/);
  });
});

describe("the command otel-sink with SINK_SILENCES and SINK_ALERT_DELIVERY", () => {
  it("delivers a notice with its contact point through the module, and takes a silence of a writer of the file", { timeout: 60_000 }, async () => {
    const folder = mkdtempSync(join(tmpdir(), "otel-sink-silences-"));
    const file = (name: string, text: string): string => {
      writeFileSync(join(folder, name), text);
      return join(folder, name);
    };
    const out = join(folder, "notices.txt");
    const port = await freePort();
    // A rule with no data sends its notice at the first evaluation.
    const env = {
      SINK_ALERTS: file("alerts.json", JSON.stringify(CONFIG)),
      SINK_SILENCES: file("silences.json", JSON.stringify(WRITERS)),
      SINK_ALERT_DELIVERY: file("delivery.mjs", `import { appendFileSync } from "node:fs";\nexport default (notice, { contactPoint }) => appendFileSync(${JSON.stringify(out)}, notice.state + " " + contactPoint.settings.topic + "\\n");\n`),
    };
    const child = await startCommand(folder, port, env);
    try {
      expect((await write(port, "POST", "", ANA, { matchers: [API], endsMs: Date.now() + MIN })).status).toBe(200);
      const read = (): string => {
        try {
          return readFileSync(out, "utf8");
        } catch {
          return "";
        }
      };
      for (let i = 0; i < 100 && read() === ""; i++) await new Promise((resolve) => setTimeout(resolve, 100));
      expect(read()).toBe("nodata sink\n");
    } finally {
      await stopCommand(child);
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
