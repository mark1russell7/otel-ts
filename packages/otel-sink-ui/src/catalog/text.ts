/**
 * The text of the data of a view, for a person who does not see the view, and the check of an answer for rows that the
 * view cannot read. It has no React and no Grafana.
 */
import { arrayOf } from "@mark1russell7/optional/read";
import { labelsText, readAlerts } from "../alerts.ts";
import { readCoverageRecord } from "../coverage.ts";
import { answerRows, type QueryRecord } from "../inspector.ts";
import { readPromql } from "../metrics.ts";
import { readLogPage, readLogql, readLogs, seriesName, severityName, valueText, type LogRow, type SeriesRow, type SinkRoute, type TabId } from "../model.ts";
import { flameValueText, readFlame, readFlameSpans, shareText, type FlameNode } from "../profiles.ts";
import { readServiceGraph } from "../service-graph.ts";
import { durationText, readTrace, readTracePage, readTraces, SPAN_STATUS } from "../traces.ts";

/** The most rows that the text of a view lists. */
export const TEXT_ROWS = 20;

/** The most characters of one line of the text. */
export const TEXT_LINE = 240;

/** The routes whose answers the text of each view reads. */
export const TEXT_ROUTES: { readonly [V in TabId]: readonly SinkRoute[] } = {
  logs: ["logs/page", "logs", "logql"],
  traces: ["trace", "traces/page", "traces", "traceql", "service-graph"],
  metrics: ["promql"],
  profiles: ["flame"],
  alerts: ["alerts"],
};

const clip = (line: string): string => (line.length > TEXT_LINE ? `${line.slice(0, TEXT_LINE - 1)}…` : line);
const more = (shown: number, total: number): readonly string[] => (total > shown ? [`… and ${total - shown} more`] : []);
const isoText = (ms: number): string => (Number.isFinite(ms) ? new Date(ms).toISOString() : "no time");

const STATUS_NAMES: Readonly<Record<number, string>> = { [SPAN_STATUS.unset]: "unset", [SPAN_STATUS.ok]: "ok", [SPAN_STATUS.error]: "error" };

/** The functions of a flame graph with their self values, the largest first. A function that two paths start counts once. */
const selfTop = (root: FlameNode): readonly FlameNode[] => {
  const byName = new Map<string, { node: FlameNode; self: number }>();
  const stack: FlameNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as FlameNode;
    const key = `${node.name}\u0000${node.file}`;
    const seen = byName.get(key);
    if (seen === undefined) byName.set(key, { node, self: node.self });
    else seen.self += node.self;
    for (const child of node.children) stack.push(child);
  }
  return [...byName.values()]
    .sort((a, b) => b.self - a.self || a.node.name.localeCompare(b.node.name))
    .map((entry) => ({ ...entry.node, self: entry.self }));
};

/**
 * This function gives the lines of the text of a view from its newest answer. `records` is the log of the queries, the
 * newest first. A failed query gives its problem. With no answer, the text says so.
 */
export const dataText = (view: TabId, records: readonly QueryRecord[]): readonly string[] => {
  const record = records.find((r) => TEXT_ROUTES[view].includes(r.route));
  if (record === undefined) return ["No data yet."];
  if (record.problem !== undefined) return [clip(`The query of the route ${record.route} failed: ${record.problem}`)];
  const { answer } = record;
  if (view === "logs") {
    const seriesLines = (series: readonly SeriesRow[]): readonly string[] => [
      `${series.length} series`,
      ...series.slice(0, TEXT_ROWS).map((s) => clip(`${seriesName(s.labels)}: ${s.points.length} points`)),
      ...more(TEXT_ROWS, series.length),
    ];
    let rows: readonly LogRow[];
    if (record.route === "logql") {
      const read = readLogql(answer);
      if (read === undefined) return ["The answer is not a LogQL result."];
      if (read.kind === "series") return seriesLines(read.series);
      rows = read.rows;
    } else rows = record.route === "logs" ? readLogs(answer) : readLogPage(answer).rows;
    return [
      `${rows.length} log records`,
      ...rows.slice(0, TEXT_ROWS).map((r) => clip(`${isoText(r.timeMs)} ${severityName(r.severity)} ${r.service} ${r.body}`)),
      ...more(TEXT_ROWS, rows.length),
    ];
  }
  if (view === "traces") {
    if (record.route === "trace") {
      const { spans } = readTrace(answer);
      return [
        `${spans.length} spans`,
        ...[...spans]
          .sort((a, b) => a.startMs - b.startMs)
          .slice(0, TEXT_ROWS)
          .map((s) => clip(`${s.service} ${s.name}: ${durationText(s.durationMs)}, status ${STATUS_NAMES[s.status] ?? String(s.status)}`)),
        ...more(TEXT_ROWS, spans.length),
      ];
    }
    if (record.route === "traceql") return [`${answerRows(answer) ?? 0} traces matched the TraceQL query`];
    if (record.route === "service-graph") {
      const { nodes, edges } = readServiceGraph(answer);
      return [
        `${nodes.length} services, ${edges.length} edges`,
        ...edges.slice(0, TEXT_ROWS).map((e) => clip(`${e.client} to ${e.server}: ${e.calls} calls, ${e.errors} failed, p95 ${durationText(e.p95Ms)}`)),
        ...more(TEXT_ROWS, edges.length),
      ];
    }
    const traces = record.route === "traces" ? readTraces(answer) : readTracePage(answer).rows;
    return [
      `${traces.length} traces`,
      ...traces
        .slice(0, TEXT_ROWS)
        .map((t) => clip(`${t.service} ${t.name}: ${durationText(t.durationMs)}, ${t.spans} spans${t.failed > 0 ? `, ${t.failed} failed` : ""}, trace ${t.traceId}`)),
      ...more(TEXT_ROWS, traces.length),
    ];
  }
  if (view === "metrics") {
    const series = readPromql(answer)?.series;
    if (series === undefined) return ["The answer has no series."];
    return [
      `${series.length} series`,
      ...series.slice(0, TEXT_ROWS).map((s) => {
        const last = s.points[s.points.length - 1];
        return clip(`${seriesName(s.labels)}: ${s.points.length} points${last === undefined ? "" : `, last value ${valueText(last.value)}`}`);
      }),
      ...more(TEXT_ROWS, series.length),
    ];
  }
  if (view === "alerts") {
    const record = readAlerts(answer);
    if (record === undefined) return ["The answer has no alert rules."];
    const { rules, unread } = record;
    return [
      `${rules.length} alert rules${unread === 0 ? "" : `, ${unread} not readable`}`,
      ...rules.slice(0, TEXT_ROWS).map((r) => clip(`${r.title}: ${r.state}${r.instances.map((one) => `; ${labelsText(one.labels) || "no labels"} ${one.state}`).join("")}`)),
      ...more(TEXT_ROWS, rules.length),
    ];
  }
  const flame = readFlame(answer);
  if (flame === undefined) return ["The answer has no flame graph."];
  const top = selfTop(flame.root);
  return [
    `${flameValueText(flame.root.total, flame.sampleUnit)} in ${flame.profiles} profiles`,
    ...top.slice(0, 10).map((n) => clip(`${n.name}${n.file === "" ? "" : ` (${n.file})`}: self ${flameValueText(n.self, flame.sampleUnit)}, ${shareText(n.self, flame.root.total)}`)),
  ];
};

/**
 * This function counts the rows of an answer that a view cannot read: the rows that the answer has, less the rows that
 * the decoder of the route keeps. An answer that the decoder of its route cannot read as a whole counts 1. It never throws.
 */
export const unreadableRows = (route: SinkRoute, answer: unknown): number => {
  try {
    const raw = answerRows(answer) ?? 0;
    const lost = (kept: number | undefined): number => (kept === undefined ? 1 : Math.max(0, raw - kept));
    switch (route) {
      case "logs":
        return lost(readLogs(answer).length);
      case "logs/page":
        return lost(readLogPage(answer).rows.length);
      case "logql": {
        const read = readLogql(answer);
        return lost(read === undefined ? undefined : read.kind === "logs" ? read.rows.length : read.series.length);
      }
      case "traces":
        return lost(readTraces(answer).length);
      case "traces/page":
        return lost(readTracePage(answer).rows.length);
      case "trace":
        return lost(readTrace(answer).spans.length);
      case "promql":
        return lost(readPromql(answer)?.series.length);
      // These answers have their rows in fields that `answerRows` does not count.
      case "alerts": {
        const record = readAlerts(answer);
        return record === undefined ? 1 : record.rules.reduce((sum, rule) => sum + rule.unread, record.unread);
      }
      case "coverage/floors":
        return readCoverageRecord(answer)?.unread ?? 1;
      case "service-graph":
        return (arrayOf(answer, "edges", (edge) => edge)?.length ?? 1) - readServiceGraph(answer).edges.length;
      case "flame":
        return readFlame(answer) === undefined ? 1 : 0;
      case "flame/spans":
        return lost(readFlameSpans(answer)?.spans.length ?? 0);
      default:
        return 0;
    }
  } catch {
    return 1;
  }
};
