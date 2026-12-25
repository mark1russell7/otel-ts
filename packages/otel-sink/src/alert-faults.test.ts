/**
 * The faults of the sends and of the writes of the alert engine. A contact point that fails, stalls or resets gets the
 * notice again until it takes it. A store that takes no write gets the records of the states at the next tick. A
 * restart keeps the notices that did not go out.
 */
import { createServer } from "node:net";
import { startNodeContext } from "@mark1russell7/otel-ts/node/context";
import { startScriptedServer, type ScriptedReply } from "@mark1russell7/rigor-testkit/http";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SpanStatusCode } from "@opentelemetry/api";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";
import {
  ALERT_NOTIFICATION_EVENT,
  ALERT_STATE_EVENT,
  alertEngine,
  FIRST_RESEND_MS,
  MAX_CANCEL_TRIES,
  type AlertingConfig,
  type AlertEngineOptions,
  type AlertNotification,
} from "./alerting.ts";
import type { PointRow } from "./otlp.ts";
import { events } from "./query.ts";
import { openStore, type Rows, type Store } from "./store.ts";

const T0 = 1_700_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;

const configOf = (url = "http://127.0.0.1:1/"): AlertingConfig => ({
  rules: [
    {
      id: "queue-deep",
      title: "The queue is deep",
      query: { language: "promql", text: "queue_depth", rangeMs: MIN, stepMs: MIN },
      condition: { op: ">", threshold: 5 },
      pendingMs: 0,
      noData: "normal",
    },
  ],
  contactPoints: [{ name: "phone", kind: "webhook", settings: { url } }],
  policy: { contactPoint: "phone", repeatIntervalMs: 4 * HOUR },
});

const point = (atMs: number, value: number): PointRow => ({ timeNs: BigInt(atMs) * 1_000_000n, service: "api", metric: "queue_depth", attributes: "{}", value, histogram: null });

/** The records of an event name: the minutes from T0, and the attributes with the names */
const history = (store: Store, name: string, ...keys: string[]) =>
  events(store.db, { name, sinceMs: 0, limit: 1000 })
    .reverse()
    .map((e) => [(e.timeMs - T0) / MIN, ...keys.map((key) => e.attributes[`otel_sink.alert.${key}`])]);
const notices = (store: Store) => history(store, ALERT_NOTIFICATION_EVENT, "operation", "delivery");
const states = (store: Store) => history(store, ALERT_STATE_EVENT, "previous", "state");

/** The delivery module of the README: a POST of the notice as JSON */
const post: NonNullable<AlertEngineOptions["onNotification"]> = async (notice, { contactPoint, signal }) => {
  const answer = await fetch(String(contactPoint.settings?.["url"]), { method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify(notice) });
  if (!answer.ok) throw new Error(`the contact point answered ${answer.status}`);
};

/** A delivery that fails while `down` is true */
const switched = () => {
  const sent: AlertNotification[] = [];
  const state = { down: true, tries: 0, error: new Error("the contact point is down") };
  return {
    sent,
    state,
    send: (notice: AlertNotification) => {
      state.tries++;
      if (state.down) throw state.error;
      sent.push(notice);
    },
  };
};

describe("a contact point that fails", () => {
  it("gets the alert and its end again after a refusal and after a stall, one time each", async () => {
    const refusal: ScriptedReply = { status: 503 };
    const server = await startScriptedServer({ routes: [{ method: "POST", path: "/hook", replies: [refusal, { delayMs: 60_000 }, { status: 200 }, refusal, { status: 200 }] }] });
    const store = openStore(":memory:");
    try {
      const engine = alertEngine(configOf(`${server.url}/hook`), () => store, { onNotification: post, deliveryTimeoutMs: 300 });
      store.insert({ points: Array.from({ length: 10 }, (_, minute) => point(T0 + minute * MIN, minute < 7 ? 10 : 1)) });
      for (let minute = 0; minute < 10; minute++) await engine.tick(T0 + minute * MIN);
      expect(notices(store)).toEqual([
        [0, "alert", "failed"],
        [1, "alert", "failed"],
        // The wait after the second failure is 1 minute.
        [2, "alert", "sent"],
        [7, "cancel", "failed"],
        [8, "cancel", "sent"],
      ]);
      expect(server.requests.map((r) => (JSON.parse(r.body) as AlertNotification).cap.msgType)).toEqual(["alert", "alert", "alert", "cancel", "cancel"]);
      expect(engine.counts().notifications).toEqual({ alert: 1, update: 0, cancel: 1, silenced: 0, failed: 3 });
      expect(states(store)).toEqual([[0, "normal", "alerting"], [7, "alerting", "normal"]]);
    } finally {
      store.close();
      await server.close();
    }
  });

  it("gets the alert again after a reset of the connection", async () => {
    let connections = 0;
    const server = createServer((socket) => {
      connections++;
      socket.on("error", () => undefined);
      if (connections === 1) socket.once("data", () => socket.resetAndDestroy());
      else socket.once("data", () => socket.end("HTTP/1.1 204 No Content\r\nconnection: close\r\n\r\n"));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const store = openStore(":memory:");
    try {
      const engine = alertEngine(configOf(`http://127.0.0.1:${typeof address === "object" ? address?.port : 0}/`), () => store, { onNotification: post });
      store.insert({ points: [point(T0, 10)] });
      for (const minute of [0, 1, 2]) await engine.tick(T0 + minute * MIN);
      expect(notices(store)).toEqual([[0, "alert", "failed"], [1, "alert", "sent"]]);
    } finally {
      store.close();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("waits two times longer after each failure, up to the repeat interval", async () => {
    const store = openStore(":memory:");
    const contact = switched();
    try {
      const engine = alertEngine(configOf(), () => store, { onNotification: contact.send });
      const STEP = FIRST_RESEND_MS / 2;
      for (let at = 0; at <= 20 * HOUR; at += STEP) {
        // The gauge has a point at each tick, so no series ends.
        store.insert({ points: [point(T0 + at, 10)] });
        await engine.tick(T0 + at);
      }
      const times = notices(store).map(([minute]) => Number(minute) * MIN);
      const waits = times.slice(1).map((at, i) => at - times[i]!);
      expect(waits).toEqual([...Array.from({ length: 9 }, (_, i) => FIRST_RESEND_MS * 2 ** i), 4 * HOUR, 4 * HOUR, 4 * HOUR]);
    } finally {
      store.close();
    }
  }, 30_000);

  it("drops the notice of an end after its last try, and then the instance", async () => {
    const store = openStore(":memory:");
    const contact = switched();
    try {
      const engine = alertEngine(configOf(), () => store, { onNotification: contact.send });
      store.insert({ points: [point(T0, 10)] });
      contact.state.down = false;
      await engine.tick(T0);
      contact.state.down = true;
      // The series ends after the lookback. The instance stays while its notice is open.
      const later = T0 + HOUR;
      await engine.tick(later);
      expect(engine.view(later).rules[0]?.instances.map((i) => i.state)).toContain("normal");
      for (let k = 0; k < 12 * 60; k++) await engine.tick(later + k * MIN);
      expect(notices(store).filter(([, operation]) => operation === "cancel")).toHaveLength(MAX_CANCEL_TRIES);
      expect(engine.view(later).rules[0]?.instances.filter((i) => i.labels["service"] === "api")).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("gets an alert for a new firing when the notice of the end before it did not go out", async () => {
    const store = openStore(":memory:");
    const contact = switched();
    try {
      const engine = alertEngine(configOf(), () => store, { onNotification: contact.send });
      store.insert({ points: [point(T0, 10), point(T0 + MIN, 1), point(T0 + 2 * MIN, 10)] });
      contact.state.down = false;
      await engine.tick(T0);
      contact.state.down = true;
      await engine.tick(T0 + MIN);
      contact.state.down = false;
      await engine.tick(T0 + 2 * MIN);
      expect(notices(store)).toEqual([[0, "alert", "sent"], [1, "cancel", "failed"], [2, "alert", "sent"]]);
    } finally {
      store.close();
    }
  });

  it("gives a span for each delivery, with the error of a failed one", async () => {
    const capture = captureTelemetry({ sdk: "external" });
    const otel = startNodeContext({ serviceName: "otel-sink", spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })], env: {} });
    const store = openStore(":memory:");
    const contact = switched();
    try {
      const engine = alertEngine(configOf(), () => store, { onNotification: contact.send });
      store.insert({ points: [point(T0, 10)] });
      await engine.tick(T0);
      // The next send fails with an error that has a kind: its type is the kind, not the name of the class
      contact.state.error = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), { code: "ECONNREFUSED" });
      await engine.tick(T0 + MIN);
      contact.state.down = false;
      await engine.tick(T0 + 5 * MIN);
      const spans = (await capture.spans()).filter((span) => span.name === "otel_sink.alert.deliver");
      expect(spans.map((span) => [span.status.code, span.attributes["error.type"], span.attributes["otel_sink.alert.contact_point"], span.attributes["otel_sink.alert.operation"]])).toEqual([
        [SpanStatusCode.ERROR, "Error", "phone", "alert"],
        [SpanStatusCode.ERROR, "unavailable", "phone", "alert"],
        [SpanStatusCode.UNSET, undefined, "phone", "alert"],
      ]);
    } finally {
      store.close();
      await otel.shutdown();
    }
  });
});

describe("a restart of the alert engine", () => {
  it("sends an alert that failed before the restart, and no alert that went out", async () => {
    const store = openStore(":memory:");
    const contact = switched();
    try {
      store.insert({ points: [point(T0, 10)] });
      const start = () => alertEngine(configOf(), () => store, { onNotification: contact.send });
      await start().tick(T0);
      contact.state.down = false;
      await start().tick(T0 + MIN);
      await start().tick(T0 + 2 * MIN);
      expect(contact.sent.map((n) => [(n.atMs - T0) / MIN, n.cap.msgType])).toEqual([[1, "alert"]]);
    } finally {
      store.close();
    }
  });

  it("sends a notice of an end that failed before the restart, and drops one that is older than its last try", async () => {
    for (const [restartMinute, expected] of [[2, [[2, "cancel"]]], [120, []]] as const) {
      const store = openStore(":memory:");
      const contact = switched();
      try {
        store.insert({ points: [point(T0, 10), point(T0 + MIN, 1)] });
        const start = () => alertEngine(configOf(), () => store, { onNotification: contact.send });
        const first = start();
        contact.state.down = false;
        await first.tick(T0);
        contact.state.down = true;
        await first.tick(T0 + MIN);
        contact.state.down = false;
        contact.sent.length = 0;
        const second = start();
        await second.tick(T0 + restartMinute * MIN);
        await second.tick(T0 + (restartMinute + 1) * MIN);
        expect(contact.sent.map((n) => [(n.atMs - T0) / MIN, n.cap.msgType])).toEqual(expected);
      } finally {
        store.close();
      }
    }
  });

  it("sends the alert of an instance that a silence held before the restart, after the silence ends", async () => {
    const store = openStore(":memory:");
    const contact = switched();
    contact.state.down = false;
    try {
      store.insert({ points: [point(T0, 10)] });
      const config = { ...configOf(), silences: [{ id: "work", matchers: [{ label: "service", op: "=" as const, value: "api" }], startsMs: T0, endsMs: T0 + 2 * MIN }] };
      const start = () => alertEngine(config, () => store, { onNotification: contact.send });
      await start().tick(T0);
      await start().tick(T0 + MIN);
      expect(contact.sent).toEqual([]);
      await start().tick(T0 + 3 * MIN);
      expect(contact.sent.map((n) => [(n.atMs - T0) / MIN, n.cap.msgType])).toEqual([[3, "alert"]]);
    } finally {
      store.close();
    }
  });
});

describe("a store that takes no write", () => {
  it("gets the records of the tick at the next tick, one time, and no notice goes out two times", async () => {
    const store = openStore(":memory:");
    const contact = switched();
    contact.state.down = false;
    let full = false;
    const faulty = {
      db: store.db,
      insert: (rows: Rows) => {
        if (full) throw new Error("database or disk is full");
        store.insert(rows);
      },
    };
    try {
      store.insert({ points: [point(T0, 10), point(T0 + 2 * MIN, 1)] });
      const engine = alertEngine(configOf(), () => faulty, { onNotification: contact.send });
      full = true;
      await expect(engine.tick(T0)).rejects.toThrow("disk is full");
      await expect(engine.tick(T0 + MIN)).rejects.toThrow("disk is full");
      expect(states(store)).toEqual([]);
      full = false;
      await engine.tick(T0 + 2 * MIN);
      await engine.tick(T0 + 3 * MIN);
      expect(states(store)).toEqual([[0, "normal", "alerting"], [2, "alerting", "normal"]]);
      expect(notices(store)).toEqual([[0, "alert", "sent"], [2, "cancel", "sent"]]);
      expect(contact.sent.map((n) => n.cap.msgType)).toEqual(["alert", "cancel"]);
    } finally {
      store.close();
    }
  });

  it("waits for the write lock before the write of the records", async () => {
    const store = openStore(":memory:");
    const order: string[] = [];
    try {
      store.insert({ points: [point(T0, 10)] });
      const engine = alertEngine(configOf(), () => ({
        db: store.db,
        writable: async () => {
          await Promise.resolve();
          order.push("writable");
        },
        insert: () => void order.push("insert"),
      }));
      await engine.tick(T0);
      expect(order).toEqual(["writable", "insert"]);
    } finally {
      store.close();
    }
  });
});
