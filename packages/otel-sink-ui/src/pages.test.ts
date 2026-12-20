import { describe, expect, it } from "vitest";
import { countText, logParams, queryLogPage, rangeOf, readLogPage, readPage, withCursor, type SinkQuery } from "./model.ts";
import { sampleQuery } from "./sample.ts";
import { queryTracePage, readTracePage, traceParams } from "./traces.ts";

const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);

describe("the decoders of a page", () => {
  it("reads the rows, the total and the cursor of a page of logs and of traces", () => {
    const log = { timeMs: 1, service: "api", severity: 9, body: "x", traceId: null, spanId: null, attributes: {} };
    expect(readLogPage({ logs: [log, { no: "row" }], total: 1200, next: "17-0-4" })).toEqual({
      rows: [{ ...log, resource: null, scope: null }],
      total: 1200,
      next: "17-0-4",
    });
    const trace = { traceId: "a".repeat(32), service: "api", name: "GET /", startMs: 1, durationMs: 2, spans: 1, failed: 0, services: ["api"] };
    const page = readTracePage({ traces: [trace], total: 250, next: null });
    expect([page.rows.map((row) => row.traceId), page.total, page.next]).toEqual([[trace.traceId], 250, null]);
  });

  it("gives no total for a bad count, and no cursor for an empty or missing one", () => {
    const id = (value: unknown) => (typeof value === "number" ? value : undefined);
    expect(readPage({ rows: [1, "x", 2], total: -1, next: "" }, "rows", id)).toEqual({ rows: [1, 2], total: undefined, next: null });
    expect(readPage({ rows: [], total: 1.5 }, "rows", id)).toEqual({ rows: [], total: undefined, next: null });
    expect(readPage(null, "rows", id)).toEqual({ rows: [], total: undefined, next: null });
  });
});

describe("the count of a list of pages", () => {
  it("gives the count of the list and the count of all the matches", () => {
    expect(countText(500, 2000, "records")).toBe("500 of 2,000 records");
    expect(countText(2000, 2000, "records")).toBe("2,000 records");
    expect(countText(37, undefined, "traces")).toBe("37 traces");
    expect(countText(0, 0, "records")).toBe("0 records");
    // With no count of the matches, a full list says that it has only the newest records, as before the pages.
    expect(countText(500, undefined, "records", 500)).toBe("500 records (the newest 500)");
    expect(countText(499, undefined, "records", 500)).toBe("499 records");
  });

  it("adds the cursor to the parameters only when there is one", () => {
    expect(withCursor({ since: 1 }, undefined)).toEqual({ since: 1 });
    expect(withCursor({ since: 1 }, "17-4")).toEqual({ since: 1, cursor: "17-4" });
  });
});

describe("the page routes of the sample", () => {
  it("gives each sample log record once through the pages, with the total", async () => {
    const query = sampleQuery(NOW);
    const range = rangeOf("1h", NOW);
    const all = (await query("logs", logParams({ range, limit: 1000 }))) as unknown[];
    const seen: unknown[] = [];
    let cursor: string | undefined;
    do {
      const page = readLogPage(await query("logs/page", withCursor(logParams({ range, limit: 150 }), cursor)));
      expect(page.total).toBe(all.length);
      seen.push(...page.rows);
      cursor = page.next ?? undefined;
    } while (cursor !== undefined);
    expect(seen.length).toBe(all.length);
  });

  it("gives the sample traces through the pages, with the total", async () => {
    const query = sampleQuery(NOW);
    const params = traceParams({ range: rangeOf("1h", NOW), service: "", limit: 60 });
    const first = readTracePage(await query("traces/page", params));
    const second = readTracePage(await query("traces/page", withCursor(params, first.next ?? undefined)));
    expect(first.rows.length).toBe(60);
    expect(first.total).toBeGreaterThan(60);
    expect(second.rows[0]?.traceId).not.toBe(first.rows[0]?.traceId);
    expect(new Set([...first.rows, ...second.rows].map((row) => row.traceId)).size).toBe(first.rows.length + second.rows.length);
  });
});

describe("a query function with no page routes", () => {
  const log = { timeMs: 1, service: "api", severity: 9, body: "x", traceId: null, spanId: null, attributes: {} };
  const range = rangeOf("1h", NOW);

  it("reads the first page from the old route once the page route fails, and then at once", async () => {
    const routes: string[] = [];
    // As a page of a site that serves only the old routes: it refuses each other route.
    const query: SinkQuery = async (route) => {
      routes.push(route);
      if (route === "logs") return [log, log];
      throw new Error(`The site does not serve the sink route "${route}" to this reader.`);
    };
    expect(await queryLogPage(query, { range }, undefined)).toEqual({ rows: [{ ...log, resource: null, scope: null }, { ...log, resource: null, scope: null }], total: undefined, next: null });
    expect(routes).toEqual(["logs/page", "logs"]);
    await queryLogPage(query, { range }, undefined);
    expect(routes).toEqual(["logs/page", "logs", "logs"]);
  });

  it("reads the old route when the page route gives no page, as a sample that answers an empty array", async () => {
    const query: SinkQuery = async (route) => (route === "traces" ? [{ traceId: "a".repeat(32), service: "api", name: "GET /", startMs: 1, durationMs: 2, spans: 1, failed: 0, services: ["api"] }] : []);
    const page = await queryTracePage(query, { range, service: "" }, undefined);
    expect([page.rows.length, page.total, page.next]).toEqual([1, undefined, null]);
  });

  it("gives the problem of an older page to the view, with no fallback", async () => {
    const query: SinkQuery = async () => {
      throw new Error("the sink is gone");
    };
    await expect(queryLogPage(query, { range }, "17-0-4")).rejects.toThrow("the sink is gone");
  });
});
