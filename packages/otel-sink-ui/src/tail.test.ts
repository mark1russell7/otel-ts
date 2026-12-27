import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LogRow, SinkParams, SinkRoute } from "./model.ts";
import { mergeTail, startTail, TAIL_POLL_MS, tailParams, type TailState } from "./tail.ts";

const row = (timeMs: number, body = `line ${timeMs}`): LogRow => ({
  timeMs,
  service: "api",
  severity: 9,
  body,
  traceId: null,
  spanId: null,
  attributes: {},
  resource: null,
  scope: null,
});

/** A fake sink: the logs route gives the records from `since`, the newest first, up to `limit` */
const fakeSink = () => {
  const records: LogRow[] = [];
  const calls: SinkParams[] = [];
  let fail: Error | undefined;
  const query = vi.fn(async (route: SinkRoute, params: SinkParams): Promise<unknown> => {
    calls.push(params);
    if (fail !== undefined) throw fail;
    expect(route).toBe("logs");
    const since = Number(params["since"]);
    const limit = Number(params["limit"]);
    return records
      .filter((r) => r.timeMs >= since)
      .sort((a, b) => b.timeMs - a.timeMs)
      .slice(0, limit);
  });
  return {
    query,
    calls,
    add: (...rows: LogRow[]) => records.push(...rows),
    failWith: (error: Error | undefined) => {
      fail = error;
    },
  };
};

const times = (state: TailState): number[] => state.rows.map((r) => r.timeMs);

describe("the parameters of a poll", () => {
  it("start at the newest record, with no end time, and keep the filters", () => {
    expect(TAIL_POLL_MS).toBe(2000);
    expect(tailParams({}, 1000.7)).toEqual({ since: 1000, limit: 500 });
    expect(tailParams({ service: "api", severity: 13, limit: 20 }, 5)).toEqual({ since: 5, limit: 20, service: "api", severity: 13 });
    expect(tailParams({ service: "" }, -4)).toEqual({ since: 0, limit: 500 });
  });
});

describe("the merge of a poll", () => {
  it("puts the new records at the top and drops the records of the newest millisecond that it has", () => {
    const merged = mergeTail([row(20), row(10)], [row(30), row(20), row(25)], 10);
    expect(merged.rows.map((r) => r.timeMs)).toEqual([30, 25, 20, 10]);
    expect(merged.added).toBe(2);
  });

  it("keeps a second record of the newest millisecond with another body", () => {
    const merged = mergeTail([row(20, "a")], [row(20, "a"), row(20, "b")], 10);
    expect(merged.rows.map((r) => r.body)).toEqual(["b", "a"]);
  });

  it("keeps at most the cap, the newest first", () => {
    expect(mergeTail([row(2), row(1)], [row(4), row(3)], 3).rows.map((r) => r.timeMs)).toEqual([4, 3, 2]);
  });
});

describe("the live tail on a fake clock", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("polls at once from the newest record, then each 2 s after the end of a poll", async () => {
    const sink = fakeSink();
    sink.add(row(100));
    const tail = startTail({ query: sink.query, filter: { service: "api" }, rows: [row(100)], sinceMs: 0, onChange: () => {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(sink.calls).toEqual([{ since: 100, limit: 500, service: "api" }]);
    await vi.advanceTimersByTimeAsync(TAIL_POLL_MS - 1);
    expect(sink.calls).toHaveLength(1);
    sink.add(row(150));
    await vi.advanceTimersByTimeAsync(1);
    expect(sink.calls).toHaveLength(2);
    expect(times(tail.state())).toEqual([150, 100]);
    await vi.advanceTimersByTimeAsync(TAIL_POLL_MS);
    expect(sink.calls.map((c) => c["since"])).toEqual([100, 100, 150]);
    tail.stop();
  });

  it("starts at `sinceMs` with no record, and shows new records at the top as they arrive", async () => {
    const sink = fakeSink();
    sink.add(row(5), row(50));
    const states: TailState[] = [];
    const tail = startTail({ query: sink.query, filter: {}, sinceMs: 10, onChange: (s) => states.push(s) });
    await vi.advanceTimersByTimeAsync(0);
    expect(times(tail.state())).toEqual([50]);
    sink.add(row(60), row(70));
    await vi.advanceTimersByTimeAsync(TAIL_POLL_MS);
    expect(times(tail.state())).toEqual([70, 60, 50]);
    // A poll with no new record gives no new state.
    await vi.advanceTimersByTimeAsync(TAIL_POLL_MS);
    expect(states).toHaveLength(2);
    tail.stop();
  });

  it("keeps at most the cap of lines and counts the records that the cap pushed out", async () => {
    const sink = fakeSink();
    sink.add(row(3), row(4), row(5), row(6));
    const tail = startTail({ query: sink.query, filter: {}, rows: [row(3), row(2), row(1)], sinceMs: 0, cap: 2, onChange: () => {} });
    expect(times(tail.state())).toEqual([3, 2]);
    expect(tail.state().dropped).toBe(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(times(tail.state())).toEqual([6, 5]);
    expect(tail.state().dropped).toBe(4);
    tail.stop();
  });

  it("holds still while paused, and polls at once from the newest record on resume", async () => {
    const sink = fakeSink();
    const tail = startTail({ query: sink.query, filter: {}, rows: [row(10)], sinceMs: 0, onChange: () => {} });
    await vi.advanceTimersByTimeAsync(0);
    tail.pause();
    expect(tail.state().paused).toBe(true);
    sink.add(row(20), row(30));
    await vi.advanceTimersByTimeAsync(10 * TAIL_POLL_MS);
    expect(sink.calls).toHaveLength(1);
    expect(times(tail.state())).toEqual([10]);
    tail.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(tail.state().paused).toBe(false);
    expect(sink.calls).toHaveLength(2);
    expect(sink.calls[1]?.["since"]).toBe(10);
    expect(times(tail.state())).toEqual([30, 20, 10]);
    await vi.advanceTimersByTimeAsync(TAIL_POLL_MS);
    expect(sink.calls).toHaveLength(3);
    tail.stop();
  });

  it("drops the answer of a poll that was running when the tail paused", async () => {
    let release: (value: unknown) => void = () => {};
    const query = vi.fn(() => new Promise<unknown>((resolve) => (release = resolve)));
    const tail = startTail({ query, filter: {}, sinceMs: 0, onChange: () => {} });
    tail.pause();
    release([row(1)]);
    await vi.advanceTimersByTimeAsync(10 * TAIL_POLL_MS);
    expect(tail.state().rows).toEqual([]);
    expect(query).toHaveBeenCalledTimes(1);
    tail.stop();
  });

  it("keeps the records after a failed poll, shows its problem and tries again", async () => {
    const sink = fakeSink();
    sink.add(row(1));
    const tail = startTail({ query: sink.query, filter: {}, sinceMs: 0, onChange: () => {} });
    await vi.advanceTimersByTimeAsync(0);
    sink.failWith(new Error("offline"));
    await vi.advanceTimersByTimeAsync(TAIL_POLL_MS);
    expect(tail.state().problem).toBe("offline");
    expect(times(tail.state())).toEqual([1]);
    sink.failWith(undefined);
    await vi.advanceTimersByTimeAsync(TAIL_POLL_MS);
    expect(tail.state().problem).toBeUndefined();
    tail.stop();
  });

  it("does not poll while the page is hidden, and polls at once from the newest record when it shows", async () => {
    const sink = fakeSink();
    let hidden = false;
    const tail = startTail({ query: sink.query, filter: {}, rows: [row(10)], sinceMs: 0, hidden: () => hidden, onChange: () => {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(sink.calls).toHaveLength(1);
    hidden = true;
    sink.add(row(20));
    await vi.advanceTimersByTimeAsync(10 * TAIL_POLL_MS);
    expect(sink.calls).toHaveLength(1);
    // An event of the page while it is still hidden starts no poll.
    tail.shown();
    expect(sink.calls).toHaveLength(1);
    hidden = false;
    tail.shown();
    tail.shown();
    await vi.advanceTimersByTimeAsync(0);
    expect(sink.calls.map((c) => c["since"])).toEqual([10, 10]);
    expect(times(tail.state())).toEqual([20, 10]);
    await vi.advanceTimersByTimeAsync(TAIL_POLL_MS);
    expect(sink.calls).toHaveLength(3);
    tail.stop();
  });

  it("starts no second poll when the page shows before the next poll is due", async () => {
    const sink = fakeSink();
    let hidden = false;
    const tail = startTail({ query: sink.query, filter: {}, sinceMs: 0, hidden: () => hidden, onChange: () => {} });
    await vi.advanceTimersByTimeAsync(TAIL_POLL_MS / 2);
    hidden = true;
    tail.shown();
    hidden = false;
    tail.shown();
    await vi.advanceTimersByTimeAsync(0);
    expect(sink.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(TAIL_POLL_MS / 2);
    expect(sink.calls).toHaveLength(2);
    tail.stop();
  });

  it("stays paused or stopped when the page shows again", async () => {
    const sink = fakeSink();
    let hidden = true;
    const tail = startTail({ query: sink.query, filter: {}, sinceMs: 0, hidden: () => hidden, onChange: () => {} });
    await vi.advanceTimersByTimeAsync(TAIL_POLL_MS);
    expect(sink.calls).toHaveLength(0);
    tail.pause();
    hidden = false;
    tail.shown();
    await vi.advanceTimersByTimeAsync(TAIL_POLL_MS);
    expect(sink.calls).toHaveLength(0);
    tail.resume();
    expect(sink.calls).toHaveLength(1);
    hidden = true;
    await vi.advanceTimersByTimeAsync(TAIL_POLL_MS);
    tail.stop();
    hidden = false;
    tail.shown();
    await vi.advanceTimersByTimeAsync(TAIL_POLL_MS);
    expect(sink.calls).toHaveLength(1);
  });

  it("polls no more after stop", async () => {
    const sink = fakeSink();
    const tail = startTail({ query: sink.query, filter: {}, sinceMs: 0, onChange: () => {} });
    await vi.advanceTimersByTimeAsync(0);
    tail.stop();
    tail.resume();
    await vi.advanceTimersByTimeAsync(10 * TAIL_POLL_MS);
    expect(sink.calls).toHaveLength(1);
  });
});
