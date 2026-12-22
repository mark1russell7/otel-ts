import { seedOf } from "@mark1russell7/rigor-generators";
import { runModel, type Step } from "@mark1russell7/rigor-testkit/model";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { HISTORY_KEY, HISTORY_LIMIT, queryHistory, readHistory, type HistoryStorage, type PastQuery, type QueryHistory, type QueryLanguage } from "./history.ts";

/** A storage in memory, with the parts of the storage of a browser that the history uses */
const memory = (): HistoryStorage => {
  const texts = new Map<string, string>();
  return { getItem: (key) => texts.get(key) ?? null, setItem: (key, text) => void texts.set(key, text) };
};

/** The implementation: one storage, and the histories of two tabs of the browser on it */
interface Tabs {
  readonly storage: HistoryStorage;
  readonly tabs: [QueryHistory, QueryHistory];
}

/** The model: each run since the start, with the oldest first. It drops nothing. */
type Runs = PastQuery[];

/** The expected history: from the newest run back, each query one time, until the limit */
const expected = (runs: Runs): PastQuery[] => {
  const out: PastQuery[] = [];
  for (let i = runs.length - 1; i >= 0 && out.length < 50; i--) {
    const run = runs[i] as PastQuery;
    if (run.query.trim() !== "" && !out.some((o) => o.language === run.language && o.query === run.query)) out.push(run);
  }
  return out;
};

const tab = fc.constantFrom(0 as const, 1 as const);
const runStep = fc
  .tuple(tab, fc.constantFrom<QueryLanguage>("LogQL", "PromQL", "TraceQL"), fc.nat({ max: 60 }))
  .map(([at, language, n]): Step<Tabs, Runs> => {
    // Query 0 is blank.
    const past: PastQuery = { language, query: n === 0 ? "  " : `q${n}` };
    return {
      label: `run ${language} ${past.query} in tab ${at}`,
      run: (sut, model) => {
        sut.tabs[at].add(past);
        model.push(past);
      },
    };
  });
const reload = tab.map(
  (at): Step<Tabs, Runs> => ({
    label: `reload tab ${at}`,
    run: (sut) => {
      sut.tabs[at] = queryHistory(() => sut.storage);
    },
  }),
);

describe("the query history", () => {
  it("agrees with the model after each step: the last 50 queries, the newest first, each one time", () => {
    let full = 0;
    runModel<Tabs, Runs>({
      create: () => {
        const storage = memory();
        const tabs: Tabs["tabs"] = [queryHistory(() => storage), queryHistory(() => storage)];
        // Each sequence starts near the limit, so a short one also fills the history.
        const model: Runs = Array.from({ length: 48 }, (_, i) => ({ language: "LogQL", query: `q${i + 1}` }));
        for (const past of model) tabs[0].add(past);
        return { sut: { storage, tabs }, model };
      },
      steps: fc.oneof({ weight: 12, arbitrary: runStep }, { weight: 1, arbitrary: reload }),
      check: (sut, model) => {
        const want = expected(model);
        if (want.length === 50) full++;
        expect(readHistory(sut.storage.getItem(HISTORY_KEY))).toEqual(want);
        for (const history of sut.tabs)
          for (const language of ["LogQL", "PromQL", "TraceQL"] as const) expect(history.list(language)).toEqual(want.filter((w) => w.language === language).map((w) => w.query));
      },
      numRuns: 60,
      parameters: { seed: seedOf("otel-sink-ui: the ring and the order of the query history") },
    });
    // The sequences fill the history, so the limit has a test.
    expect(full).toBeGreaterThan(100);
  });

  it("drops the oldest query at query 51, and moves a query that runs again to the first place", () => {
    const storage = memory();
    const history = queryHistory(() => storage);
    for (let i = 1; i <= HISTORY_LIMIT + 1; i++) history.add({ language: "LogQL", query: `q${i}` });
    expect(history.list("LogQL")).toHaveLength(50);
    expect(history.list("LogQL").at(0)).toBe("q51");
    expect(history.list("LogQL").at(-1)).toBe("q2");
    history.add({ language: "LogQL", query: "q2" });
    expect(history.list("LogQL").slice(0, 2)).toEqual(["q2", "q51"]);
    expect(history.list("LogQL").at(-1)).toBe("q3");
  });

  it.each([null, "", "{", "null", "{}", '["q"]', '[{"language":"SQL","query":"q"}]', '[{"language":"LogQL","query":1}]'])("reads the stored text %j as an empty history", (text) => {
    expect(readHistory(text)).toEqual([]);
  });

  it("stays in memory when the browser refuses its storage", () => {
    const history = queryHistory(() => {
      throw new DOMException("refused", "SecurityError");
    });
    expect(history.list("LogQL")).toEqual([]);
    history.add({ language: "LogQL", query: "a" });
    history.add({ language: "LogQL", query: "b" });
    expect(history.list("LogQL")).toEqual(["b", "a"]);
  });

  it("keeps the queries of a full storage in memory, and stores them when the storage has room again", () => {
    const storage = memory();
    let full = false;
    const history = queryHistory(() => ({
      getItem: storage.getItem,
      setItem: (key, text) => {
        if (full) throw new DOMException("full", "QuotaExceededError");
        storage.setItem(key, text);
      },
    }));
    history.add({ language: "PromQL", query: "a" });
    full = true;
    history.add({ language: "PromQL", query: "b" });
    expect(history.list("PromQL")).toEqual(["b", "a"]);
    full = false;
    history.add({ language: "PromQL", query: "c" });
    expect(readHistory(storage.getItem(HISTORY_KEY)).map((p) => p.query)).toEqual(["c", "b", "a"]);
    expect(history.list("PromQL")).toEqual(["c", "b", "a"]);
  });
});
