/**
 * The model test of the files of the views. A small reader of RFC 4180 reads the CSV text back: each cell must be the
 * cell of the table, for each text that a log body or an attribute can hold.
 */
import { seedOf } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { csvText, flameTable, jsonText, logTable, seriesDownloadTable, spanTable, traceqlTable, traceTable, type Table } from "./download.ts";
import { readLogs, seriesName } from "./model.ts";
import { readFlame } from "./profiles.ts";
import { readTraceql } from "./traceql.ts";
import { readTrace, readTraces } from "./traces.ts";

/** The model of a CSV reader (RFC 4180): quoted fields, doubled quotes, and CRLF at the end of each row */
const parse = (text: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let at = 0;
  while (at < text.length) {
    let field = "";
    if (text[at] === '"') {
      for (at += 1; ; at += 1) {
        if (at >= text.length) throw new Error("a quote has no end");
        if (text[at] !== '"') field += text[at];
        else if (text[at + 1] === '"') field += text[++at];
        else break;
      }
      at += 1;
    } else {
      for (; at < text.length && text[at] !== "," && text[at] !== "\r"; at += 1) {
        if (text[at] === '"' || text[at] === "\n") throw new Error(`a bare field holds ${JSON.stringify(text[at])}`);
        field += text[at];
      }
    }
    row.push(field);
    if (text[at] === ",") at += 1;
    else if (text.startsWith("\r\n", at)) {
      rows.push(row);
      row = [];
      at += 2;
    } else throw new Error(`a row ends with ${JSON.stringify(text.slice(at, at + 2))}`);
  }
  return rows;
};

/** The text that a cell of a string must give: a formula gets a quote sign first, and a line break is LF */
const expected = (value: string): string => `${/^[=+\-@\t\r\n]/.test(value) ? "'" : ""}${value.replace(/\r\n?/g, "\n")}`;

const anyText = fc.string({ unit: fc.oneof(fc.constantFrom(..."\",;\r\n\t =+-@'{}é"), fc.string({ unit: "grapheme", minLength: 1, maxLength: 1 })) });

const rowsOf = (table: Table): string[][] => parse(csvText(table));

describe("the CSV text", () => {
  it("gives back each cell of each table", () => {
    const anyTable = fc.integer({ min: 2, max: 5 }).chain((width) =>
      fc.record({
        columns: fc.array(anyText, { minLength: width, maxLength: width }),
        rows: fc.array(fc.array(anyText, { minLength: width, maxLength: width }), { maxLength: 6 }),
      }),
    );
    fc.assert(
      fc.property(anyTable, (table) => {
        expect(rowsOf(table)).toEqual([table.columns, ...table.rows].map((row) => row.map(expected)));
      }),
      { seed: seedOf("otel-sink-ui: the CSV text gives back each cell"), numRuns: 500 },
    );
  });

  it("quotes commas, quotes and each kind of line break", () => {
    expect(csvText({ columns: ["a", "b"], rows: [['say "no", then', "x\ny\rz\r\nw"]] })).toBe('a,b\r\n"say ""no"", then","x\ny\nz\nw"\r\n');
  });

  it("stops a text that a spreadsheet reads as a formula, and keeps numbers as numbers", () => {
    const rows = rowsOf({ columns: ["text", "number"], rows: [['=HYPERLINK("http://x.test")', -5], ["+1", 0], ["@SUM(A1)", 1.5], ["-2+3", null]] });
    expect(rows.slice(1)).toEqual([
      [`'=HYPERLINK("http://x.test")`, "-5"],
      ["'+1", "0"],
      ["'@SUM(A1)", "1.5"],
      ["'-2+3", ""],
    ]);
  });

  it.each(["=", "+", "-", "@", "\t", "\r", "\n"])("guards a cell and a column name that start with %j", (start) => {
    const [names, cells] = rowsOf({ columns: [`${start}1+1`], rows: [[`${start}1+1`]] });
    expect([names?.[0]?.slice(0, 1), cells?.[0]?.slice(0, 1)]).toEqual(["'", "'"]);
  });

  it("writes an object as its JSON text, and no value as an empty field", () => {
    expect(rowsOf({ columns: ["a", "b", "c"], rows: [[{ k: "v" }, undefined, false]] })[1]).toEqual(['{"k":"v"}', "", "false"]);
  });
});

describe("the tables of the views", () => {
  const at = Date.UTC(2026, 11, 5, 15, 0, 0);

  it("gives one row for each log record, with its attributes and its resource", () => {
    const rows = readLogs([{ timeMs: at, service: "api", severity: 17, body: "boom, \"x\"", traceId: "ab", spanId: null, attributes: { code: 503 }, resource: { "host.name": "h1" }, scope: { name: "lib", version: "2" } }]);
    expect(rowsOf(logTable(rows))).toEqual([
      ["time", "service", "severity", "severityNumber", "body", "traceId", "spanId", "scope", "attributes", "resource"],
      ["2026-12-05T15:00:00.000Z", "api", "ERROR", "17", 'boom, "x"', "ab", "", "lib 2", '{"code":503}', '{"host.name":"h1"}'],
    ]);
    expect(JSON.parse(jsonText(rows))).toEqual(rows);
  });

  it("gives one column for each series, on one time axis", () => {
    const series = [
      { labels: { service: "a" }, points: [{ timeMs: at, value: 1 }] },
      { labels: { service: "b" }, points: [{ timeMs: at + 1000, value: -2.5 }] },
    ];
    expect(rowsOf(seriesDownloadTable(series, seriesName))).toEqual([
      ["time", '{service="a"}', '{service="b"}'],
      ["2026-12-05T15:00:00.000Z", "1", ""],
      ["2026-12-05T15:00:01.000Z", "", "-2.5"],
    ]);
  });

  it("gives one row for each trace of a list", () => {
    const rows = readTraces([{ traceId: "t1", service: "web", name: "GET /", startMs: at, durationMs: 12.5, spans: 3, failed: 1, services: ["web", "api"], endusers: ["ana"] }]);
    expect(rowsOf(traceTable(rows))).toEqual([
      ["start", "traceId", "service", "name", "durationMs", "spans", "failed", "services", "persons"],
      ["2026-12-05T15:00:00.000Z", "t1", "web", "GET /", "12.5", "3", "1", "web api", "ana"],
    ]);
  });

  it("gives one row for each span of a trace, each span after its parent", () => {
    const { spans } = readTrace({
      spans: [
        { traceId: "t1", spanId: "c", parentId: "r", service: "api", name: "query", kind: 3, startMs: at + 1, durationMs: 2, status: 2, statusMessage: "timeout", attributes: { "db.system": "sqlite" } },
        { traceId: "t1", spanId: "r", parentId: null, service: "web", name: "GET /", kind: 2, startMs: at, durationMs: 9, status: 0 },
      ],
    });
    expect(rowsOf(spanTable(spans))).toEqual([
      ["start", "spanId", "parentId", "depth", "service", "name", "kind", "durationMs", "status", "statusMessage", "attributes"],
      ["2026-12-05T15:00:00.000Z", "r", "", "0", "web", "GET /", "server", "9", "unset", "", "{}"],
      ["2026-12-05T15:00:00.001Z", "c", "r", "1", "api", "query", "client", "2", "error", "timeout", '{"db.system":"sqlite"}'],
    ]);
  });

  it("gives one row for each matched span of a TraceQL answer, with a column for each selected field", () => {
    const result = readTraceql({
      traces: [
        {
          traceId: "t1",
          service: "web",
          name: "GET /",
          startMs: at,
          durationMs: 9,
          matched: 5,
          spanSet: [
            { spanId: "a", service: "api", name: "query", startMs: at, durationMs: 2, status: 2, selected: { statusMessage: "timeout" } },
            { spanId: "b", service: "api", name: "query", startMs: at, durationMs: 3, status: 0, selected: { "span.code": 7 } },
          ],
        },
      ],
    });
    expect(rowsOf(traceqlTable(result?.traces ?? []))).toEqual([
      ["start", "traceId", "traceName", "spanId", "service", "name", "durationMs", "status", "matched", "statusMessage", "span.code"],
      ["2026-12-05T15:00:00.000Z", "t1", "GET /", "a", "api", "query", "2", "error", "5", "timeout", ""],
      ["2026-12-05T15:00:00.000Z", "t1", "GET /", "b", "api", "query", "3", "unset", "5", "", "7"],
    ]);
  });

  it("gives one row for each function of a flame graph, each function after its caller", () => {
    const graph = readFlame({ sampleType: "cpu", sampleUnit: "nanoseconds", root: { name: "root", total: 10, children: [{ name: "a", file: "a.ts", total: 6, self: 1, children: [{ name: "b", total: 5, self: 5 }] }, { name: "c", total: 4, self: 4 }] } });
    expect(rowsOf(flameTable(graph!))).toEqual([
      ["depth", "function", "file", "self", "total", "unit"],
      ["0", "root", "", "0", "10", "nanoseconds"],
      ["1", "a", "a.ts", "1", "6", "nanoseconds"],
      ["2", "b", "", "5", "5", "nanoseconds"],
      ["1", "c", "", "4", "4", "nanoseconds"],
    ]);
  });
});
