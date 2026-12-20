/**
 * The tests of the model of the query inspector: the count of rows, the JSON of an answer and the log of the queries.
 */
import { fakeClock, fakeWallClock } from "@mark1russell7/algebra/clock";
import { describe, expect, it } from "vitest";
import { answerJson, answerRows, INSPECTOR_CAP, queryLog } from "./inspector.ts";
import { positionOf } from "./model.ts";

describe("the count of the rows of an answer", () => {
  it("counts a list, or the list of rows in a field, and the spans of a trace", () => {
    expect(answerRows([1, 2, 3])).toBe(3);
    expect(answerRows({ logs: [1, 2], total: 9, next: "2" })).toBe(2);
    expect(answerRows({ kind: "series", series: [] })).toBe(0);
    expect(answerRows({ kind: "logs", records: [1] })).toBe(1);
    expect(answerRows({ spans: [1, 2], logs: [1], linkedBy: [] })).toBe(2);
    expect(answerRows({ root: { name: "all" } })).toBeUndefined();
    expect(answerRows(null)).toBeUndefined();
  });

  it("gives the name and the message of an Error as its JSON", () => {
    expect(JSON.parse(answerJson(new TypeError("no network")))).toEqual({ name: "TypeError", message: "no network" });
    expect(answerJson(undefined)).toBe("undefined");
  });
});

describe("the query log", () => {
  it("records each answer with its time, keeps the newest ones, and calls its listener", async () => {
    const monotonic = fakeClock();
    const wall = fakeWallClock(1000, monotonic);
    const log = queryLog(async (route) => {
      await monotonic.advance(5);
      return [route];
    }, { wall, monotonic });
    let calls = 0;
    const stop = log.subscribe(() => calls++);
    expect(await log.query("logs", { limit: 1 })).toEqual(["logs"]);
    expect(log.records()).toEqual([{ id: 1, route: "logs", params: { limit: 1 }, answeredMs: 1005, tookMs: 5, problem: undefined, answer: ["logs"] }]);
    expect(log.records()).toBe(log.records());
    for (let i = 0; i < INSPECTOR_CAP; i++) await log.query("services", {});
    expect(calls).toBe(INSPECTOR_CAP + 1);
    expect(log.records()).toHaveLength(INSPECTOR_CAP);
    expect(log.records()[0]?.id).toBe(INSPECTOR_CAP + 1);
    stop();
    await log.query("services", {});
    expect(calls).toBe(INSPECTOR_CAP + 1);
  });

  it("takes the time of the answer from the wall clock, and the time of the query from the monotonic clock", async () => {
    const monotonic = fakeClock(50);
    const wall = fakeWallClock(1_000_000, monotonic);
    const log = queryLog(async () => {
      await monotonic.advance(30);
      // A step of the wall clock during the query, as NTP can make it: the time of the query does not change.
      wall.set(400_000);
      return [];
    }, { wall, monotonic });
    await log.query("services", {});
    expect(log.records()[0]).toMatchObject({ answeredMs: 400_000, tookMs: 30 });
  });

  it("uses the clocks of the platform by default", async () => {
    const before = Date.now();
    const log = queryLog(async () => []);
    await log.query("services", {});
    const record = log.records()[0];
    expect(record?.answeredMs).toBeGreaterThanOrEqual(before);
    expect(record?.answeredMs).toBeLessThanOrEqual(Date.now());
    expect(record?.tookMs).toBeGreaterThanOrEqual(0);
  });

  it("records a failed query and gives the same error to the view", async () => {
    const refusal = { problems: ["bad query"], position: 3 };
    const log = queryLog(async () => {
      throw refusal;
    });
    const error = await log.query("logql", { query: "x" }).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(error).toBe(refusal);
    expect(positionOf(error)).toBe(3);
    expect(log.records()[0]?.problem).toBe("bad query");
    expect(log.records()[0]?.answer).toBe(refusal);
  });
});
