/**
 * The tests of the model of the query inspector: the count of rows, the JSON of an answer and the log of the queries.
 */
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
    let time = 0;
    const log = queryLog(async (route) => [route], { now: () => 1000 + time, elapsed: () => (time += 5) });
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
