import { describe, expect, it } from "vitest";
import { PANEL_TYPE_IDS, TIME_PANEL_IDS } from "../src/panel-types.ts";
import { readGate } from "./gate.ts";

/** A frame page with a demo DOM: a report element with its data fields and lines, and the given parts. */
function frame(fields: Record<string, string | number>, lines: readonly string[], parts = 'role="tab" role="tab" role="tab" role="tab" class="u-over" <li data-severity=1>'): string {
  const data = Object.entries(fields)
    .map(([k, v]) => ` data-${k}="${v}"`)
    .join("");
  return `<html><body><iframe></iframe><template id="demo-dom"><pre id="gate-report" hidden${data}>${lines.join("\n")}</pre><div ${parts}></div></template></body></html>`;
}

/** The field of the text probe, as the page writes it */
const layout = (under: readonly string[], overlap: readonly string[]): string => encodeURIComponent(JSON.stringify({ under, overlap }));

const FIT = { viewport: 390, client: 390, page: 390, wide: "", over: "", layout: layout([], []) };

describe("readGate", () => {
  it("fails a dashboard with a time panel that shows no mark of an event", () => {
    const of = (marked: readonly string[]): string[] => {
      const panels = PANEL_TYPE_IDS.map((type) => `data-panel="${type}" data-type="${type}" data-state="done" ${marked.includes(type) ? 'data-mark="note"' : ""}`);
      return readGate(frame(FIT, [], `data-section="a" ${panels.join("\n")}`), "x", 390, "dashboard").problems.filter((problem) => problem.includes("mark"));
    };
    expect(of(TIME_PANEL_IDS)).toEqual([]);
    for (const type of TIME_PANEL_IDS) expect(of(TIME_PANEL_IDS.filter((one) => one !== type))).toEqual([`x: the panel of the type ${type} shows no mark of an event`]);
  });

  it("passes a demo that fits its screen, with the accepted refusal of zod", () => {
    const read = readGate(frame(FIT, ["GATE csp script-src eval"]), "logs-390-dark", 390);
    expect(read.problems).toEqual([]);
    expect(read).toMatchObject({ records: 1, charts: 1, tabs: 4, viewport: 390, page: 390 });
  });

  it("accepts the refusal of zod when its line ends in a carriage return", () => {
    expect(readGate(frame(FIT, ["GATE csp script-src eval\r"]), "x", 390).problems).toEqual([]);
  });

  it("fails a screen of another width: headless Chrome keeps a window at least 500 px wide", () => {
    expect(readGate(frame({ ...FIT, viewport: 500, client: 500, page: 500 }, []), "x", 390).problems).toEqual(["x: the screen is 500 px wide, not 390 px"]);
  });

  it("fails a page wider than its screen, and names the elements past the edge", () => {
    const problems = readGate(frame({ ...FIT, page: 450, over: "div.bar to 450" }, []), "x", 390).problems;
    expect(problems).toEqual(["x: the page is 450 px wide, wider than its screen of 390 px (div.bar to 450)"]);
  });

  it("fails text that starts past the left edge of the screen", () => {
    const problems = readGate(frame({ ...FIT, layout: layout(['span "Level & <name>" from -14'], []) }, []), "x", 390).problems;
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^x: text starts past the left edge of the screen: span "Level & <name>" from -14\./);
  });

  it("fails two boxes of text that overlap, and names each pair", () => {
    const problems = readGate(frame({ ...FIT, layout: layout([], ['div.badge "error" on span "10 ms" at 340,160', 'a "x" on b "y" at 1,2']) }, []), "x", 390).problems;
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/^x: two texts overlap: div\.badge "error" on span "10 ms" at 340,160\./);
  });

  it("fails a report with no read of the text probe", () => {
    expect(readGate(frame({ ...FIT, layout: "" }, []), "x", 390).problems).toEqual(["x: the report has no read of the text probe"]);
  });

  it("fails a form control wider than its box", () => {
    const problems = readGate(frame({ ...FIT, wide: "input#service 250 px in 200 px" }, []), "x", 390).problems;
    expect(problems).toEqual(["x: a form control is wider than its box: input#service 250 px in 200 px"]);
  });

  it("fails each other GATE line: an error, a request to another origin, another refusal", () => {
    const lines = ["GATE error boom @a.js:1", "GATE request https://example.com/x", "GATE csp img-src https://example.com/i.png"];
    expect(readGate(frame(FIT, lines), "x", 390).problems).toEqual(lines.map((l) => `x: ${l}`));
  });

  it("counts the traces of the trace search, and the spans and open details of one trace", () => {
    const search = readGate(frame(FIT, [], 'role="tab" role="tab" role="tab" role="tab" data-view="traces" <li style="x" data-trace="a"> <li style="x" data-trace="b">'), "traces-390-dark", 390, "traces");
    expect(search).toMatchObject({ records: 2, charts: 1, problems: [] });
    const full = 'data-event-mark="" data-testid="context" data-testid="resource" data-testid="span-links" data-testid="linked-by"';
    const trace = readGate(frame(FIT, [], `role="tab" role="tab" role="tab" role="tab" role="treeitem" role="treeitem" data-testid="span-details" ${full}`), "trace-390-dark", 390, "trace");
    expect(trace).toMatchObject({ records: 2, charts: 1, problems: [] });
  });

  it("fails a trace whose open span shows no event mark, no context, no resource, no links and no spans that link to it", () => {
    const problems = readGate(frame(FIT, [], 'role="tab" role="tab" role="tab" role="tab" role="treeitem" data-testid="span-details"'), "x", 390, "trace").problems;
    expect(problems).toEqual([
      "x: the waterfall shows no event mark",
      "x: the span details show no context keys",
      "x: the span details show no resource",
      "x: the span details show no links",
      "x: the trace shows no spans that link to it",
    ]);
  });

  it("fails a trace search with no trace, and a trace with no span and no open details", () => {
    const tabs = 'role="tab" role="tab" role="tab" role="tab"';
    expect(readGate(frame(FIT, [], `${tabs} data-view="traces"`), "x", 390, "traces").problems).toEqual(["x: the trace search shows no trace"]);
    expect(readGate(frame(FIT, [], tabs), "x", 390, "trace").problems.slice(0, 2)).toEqual(["x: the waterfall shows no span", "x: the span details are not open"]);
  });

  it("counts the functions of the flame graph, and fails a profiles view with no graph", () => {
    const tabs = 'role="tab" role="tab" role="tab" role="tab"';
    const flame = readGate(frame(FIT, [], `${tabs} role="tree" aria-label="Flame graph" role="treeitem" role="treeitem"`), "profiles-390-dark", 390, "profiles");
    expect(flame).toMatchObject({ records: 2, charts: 1, problems: [] });
    expect(readGate(frame(FIT, [], tabs), "x", 390, "profiles").problems.slice(0, 2)).toEqual(["x: the flame graph shows no function", "x: the flame graph did not render"]);
  });

  it("counts the edges of the service graph, and fails a graph with no edge or no service", () => {
    const tabs = 'role="tab" role="tab" role="tab" role="tab"';
    const drawn = `${tabs} <g data-node="a" transform="x"> <g data-node="b" transform="x"> <g data-edge="a>b"> <tr data-row="a>b" style="x">`;
    expect(readGate(frame(FIT, [], drawn), "service-graph-390-dark", 390, "service-graph")).toMatchObject({ records: 1, charts: 1, problems: [] });
    expect(readGate(frame(FIT, [], tabs), "x", 390, "service-graph").problems.slice(0, 3)).toEqual([
      "x: the service graph shows no edge in its table",
      "x: the service graph draws no edge",
      "x: the service graph draws no service",
    ]);
  });

  it("counts the series of a LogQL metric query, and the mark and problem of a refused LogQL query", () => {
    const tabs = 'role="tab" role="tab" role="tab" role="tab"';
    const series = readGate(frame(FIT, [], `${tabs} class="u-over" <li data-series="a" style="x"> <li data-series="b" style="x">`), "logql-390-dark", 390, "logql");
    expect(series).toMatchObject({ records: 2, charts: 1, problems: [] });
    const problem = readGate(frame(FIT, [], `${tabs} data-testid="logql-problem" <mark style="x">|</mark>`), "logql-problem-390-dark", 390, "logql-problem");
    expect(problem).toMatchObject({ records: 1, charts: 1, problems: [] });
  });

  it("fails a LogQL view with no series or no chart, and a refused query with no problem or no mark", () => {
    const tabs = 'role="tab" role="tab" role="tab" role="tab"';
    expect(readGate(frame(FIT, [], tabs), "x", 390, "logql").problems).toEqual(["x: the LogQL view shows no series", "x: the LogQL series chart did not render"]);
    expect(readGate(frame(FIT, [], tabs), "x", 390, "logql-problem").problems).toEqual(["x: the LogQL problem has no mark at its position", "x: the LogQL view shows no problem"]);
  });

  it("counts the recent queries of a query box, and fails a box with no recent query", () => {
    const tabs = 'role="tab" role="tab" role="tab" role="tab" class="u-over"';
    const read = (parts: string) => readGate(frame(FIT, [], `${tabs} ${parts}`), "recent-390-dark", 390, "recent");
    expect(read('<li data-recent-query=""> <li data-recent-query="">')).toMatchObject({ records: 2, charts: 1, problems: [] });
    expect(read("").problems).toEqual(["recent-390-dark: the query box shows no recent query"]);
  });

  it("counts the series of the metrics view, and the mark and problem of a refused PromQL query", () => {
    const view = 'role="tab" role="tab" role="tab" role="tab" data-view="metrics" data-testid="metric-picker"';
    const legend = 'data-testid="series-unit" <span data-series-stats="">';
    const points = '<li data-point="up" style="x"> data-testid="point-details" data-testid="resource"';
    const series = readGate(frame(FIT, [], `${view} ${legend} class="u-over" <li data-series="a" style="x"> <li data-series="b" style="x"> ${points}`), "metrics-390-dark", 390, "metrics");
    expect(series).toMatchObject({ records: 2, charts: 1, problems: [] });
    const problem = readGate(frame(FIT, [], `${view} data-testid="promql-problem" <mark style="x">o</mark>`), "promql-problem-390-dark", 390, "promql-problem");
    expect(problem).toMatchObject({ records: 1, charts: 1, problems: [] });
  });

  it("fails a metrics view with no series, no chart or no picker, and a refused PromQL query with no problem or no mark", () => {
    const tabs = 'role="tab" role="tab" role="tab" role="tab"';
    expect(readGate(frame(FIT, [], tabs), "x", 390, "metrics").problems).toEqual([
      "x: the metrics view shows no series",
      "x: the metrics chart did not render",
      "x: the metrics view did not render",
      "x: the metrics view shows no metric picker",
      "x: the series of a picked metric show no unit",
      "x: the legend shows no smallest, largest and last values",
      "x: the metrics view shows no metric point",
      "x: the details of the newest point are not open",
      "x: the point details show no resource",
    ]);
    expect(readGate(frame(FIT, [], `${tabs} data-view="metrics" data-testid="metric-picker"`), "x", 390, "promql-problem").problems).toEqual([
      "x: the PromQL problem has no mark at its position",
      "x: the metrics view shows no problem",
    ]);
  });

  it("counts the traces of a TraceQL query with their matched spans, and the mark and problem of a refused one", () => {
    const tabs = 'role="tab" role="tab" role="tab" role="tab"';
    const list = readGate(frame(FIT, [], `${tabs} <li style="x" data-trace="a"> data-testid="span-set" <li data-set-span="b"> data-selected="name"`), "traceql-390-dark", 390, "traceql");
    expect(list).toMatchObject({ records: 1, charts: 1, problems: [] });
    const problem = readGate(frame(FIT, [], `${tabs} data-testid="traceql-problem" <mark style="x">></mark>`), "traceql-problem-390-dark", 390, "traceql-problem");
    expect(problem).toMatchObject({ records: 1, charts: 1, problems: [] });
  });

  it("fails a TraceQL view with no trace or no matched spans, and a refused TraceQL query with no problem or no mark", () => {
    const tabs = 'role="tab" role="tab" role="tab" role="tab"';
    expect(readGate(frame(FIT, [], tabs), "x", 390, "traceql").problems).toEqual([
      "x: the TraceQL view shows no trace",
      "x: the TraceQL view shows no span set",
      "x: the TraceQL results show no matched span",
      "x: the matched spans show no field of select",
    ]);
    expect(readGate(frame(FIT, [], tabs), "x", 390, "traceql-problem").problems).toEqual(["x: the TraceQL problem has no mark at its position", "x: the TraceQL view shows no problem"]);
  });

  it("passes a link whose view the page opens and writes back into the URL, and fails a page that does not", () => {
    const view = 'role="tab" role="tab" role="tab" role="tab" class="u-over" <li data-severity=1> data-tab="logs" data-service="checkout" data-range="6h"';
    const written = "?mode=dark&amp;tab=logs&amp;service=checkout&amp;range=6h&amp;saved=traceql&amp;traceql=%7B+status+%3D+error+%7D";
    const page = (url: string, parts: string): string => frame(FIT, [], parts).replace('<template id="demo-dom">', `<template id="demo-dom" data-url="${url}">`);
    expect(readGate(page(written, view), "link-390-dark", 390, "link")).toMatchObject({ records: 1, charts: 1, problems: [] });
    // The URL of the link as the gate opened it: the page did not write its saved view.
    const opened = "?mode=dark&amp;tab=logs&amp;service=checkout&amp;range=6h&amp;traceql=%7B+status+%3D+error+%7D";
    expect(readGate(page(opened, view), "x", 390, "link").problems).toEqual(["x: the URL of the page does not hold saved=traceql"]);
    expect(readGate(page("", 'role="tab" role="tab" role="tab" role="tab" class="u-over" <li data-severity=1> data-tab="logs"'), "x", 390, "link").problems).toEqual([
      "x: the page did not open the service of the link",
      "x: the page did not open the time range of the link",
      "x: the URL of the page does not hold tab=logs",
      "x: the URL of the page does not hold service=checkout",
      "x: the URL of the page does not hold range=6h",
      "x: the URL of the page does not hold traceql={ status = error }",
      "x: the URL of the page does not hold saved=traceql",
    ]);
  });

  it("passes a split view with two panes at 1280 and one pane at 390, and fails each other count of panes", () => {
    const left = 'role="tab" role="tab" role="tab" role="tab" class="u-over" <li data-severity=1> data-pane="left"';
    const both = `${left} data-pane="right" <li data-series="a" style="x">`;
    const wide = { ...FIT, viewport: 1280, client: 1280, page: 1280 };
    expect(readGate(frame(wide, [], both), "x", 1280, "split").problems).toEqual([]);
    expect(readGate(frame(FIT, [], left), "x", 390, "split").problems).toEqual([]);
    expect(readGate(frame(wide, [], left), "x", 1280, "split").problems).toEqual(["x: the right pane shows no metric series"]);
    expect(readGate(frame(FIT, [], both), "x", 390, "split").problems).toEqual(["x: a screen of 390 px shows two panes"]);
  });

  it("fails a demo that did not render, and a page with no report", () => {
    expect(readGate(frame(FIT, [], ""), "x", 390).problems).toEqual(["x: the logs view shows no record", "x: the log volume chart did not render", "x: the tabs did not render"]);
    expect(readGate("<html></html>", "x", 390).problems[0]).toBe("x: the demo has no report of the catcher");
  });
});
