/**
 * The route `traceql` of the sample data. It answers only a small part of TraceQL from the sample spans: span sets with
 * conditions and `&&`, the operator `>` between span sets, and `select`. It is not the grammar of TraceQL: a sink reads
 * each query with the grammar of Grafana. As a sink does, it leaves out the spans of the services of `hidden`.
 */
import type { SinkParams } from "./model.ts";
import { sampleWindow, scannerOf, traceRowOf, type SampleProblem, type Scanner } from "./sample-parts.ts";
import { SPAN_KINDS, type SpanRow } from "./traces.ts";
import { TRACEQL_SPANS } from "./traceql.ts";

/** The part of TraceQL that the sample answers. A sink answers a larger part. */
const SAMPLE_SUBSET = "The demo has no sink. Its sample answers only span sets { } with conditions and &&, the operator > between them, and select";

const STATUSES: readonly string[] = ["unset", "ok", "error"];

const INTRINSIC = /(?:name|statusMessage|status|kind|duration)(?![\w.:])/;
const ATTRIBUTE = /(?:span|resource)?\.[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/;

/** The nanoseconds of each unit of a duration */
const UNIT_NS: Readonly<Record<string, number>> = { us: 1e3, ms: 1e6, s: 1e9, m: 60e9, h: 3600e9 };

type SpanTest = (span: SpanRow) => boolean;

/** The parts of a query that the sample runs */
interface SamplePlan {
  /** The test of each span set. Each span of a set is a child of a span of the set before it. */
  readonly sets: readonly SpanTest[];
  /** The fields of `select` */
  readonly select: readonly string[];
}

/** The value of a field of a span, or `undefined` when the span does not have it */
const valueOf = (field: string, span: SpanRow): unknown => {
  switch (field) {
    case "name":
      return span.name;
    case "statusMessage":
      return span.statusMessage ?? "";
    case "status":
      return STATUSES[span.status];
    case "kind":
      return SPAN_KINDS[span.kind ?? 0];
    case "duration":
      return Math.round(span.durationMs * 1e6);
    default: {
      const dot = field.indexOf(".");
      const scope = field.slice(0, dot);
      const key = field.slice(dot + 1);
      const ofResource = key === "service.name" ? span.service : span.resource?.[key];
      return scope === "resource" ? ofResource : (span.attributes[key] ?? (scope === "span" ? undefined : ofResource));
    }
  }
};

const ordered = (op: string, a: number, b: number): boolean => (op === ">" ? a > b : op === ">=" ? a >= b : op === "<" ? a < b : a <= b);

/** This function reads one condition of a span set: a field, an operator and a value of the type of the field. */
const readCondition = ({ at, take, need, quoted, regex, refusal }: Scanner): SpanTest => {
  const field = (take(INTRINSIC) ?? need(ATTRIBUTE, "a field such as name, status, duration or span.key"))[0];
  const test = (op: string, want: string | number): SpanTest => (span) => {
    const value = valueOf(field, span);
    // As in the sink, a condition with a missing field or with a value of a different type is false.
    if (typeof value !== typeof want) return false;
    if (op === "=" || op === "!=") return (value === want) === (op === "=");
    return ordered(op, Number(value), Number(want));
  };
  if (field === "status" || field === "kind") {
    const op = need(/!=|=(?!~)/, "= or !=")[0];
    const words = field === "status" ? STATUSES : Object.values(SPAN_KINDS);
    return test(op, need(new RegExp(`(?:${words.join("|")})(?!\\w)`), `a ${field}: ${words.join(", ")}`)[0]);
  }
  if (field === "duration") {
    const op = need(/!=|>=|<=|=(?!~)|>|</, "=, !=, >, >=, < or <=")[0];
    const value = need(/(\d+(?:\.\d+)?)(us|ms|s|m|h)(?!\w)/, "a duration such as 250ms");
    return test(op, Math.round(Number(value[1]) * (UNIT_NS[value[2] ?? "ms"] ?? 1e6)));
  }
  const pattern = take(/=~|!~/);
  if (pattern !== undefined) {
    const valueAt = at();
    const re = regex(quoted(), true, valueAt);
    return (span) => {
      const value = valueOf(field, span);
      return typeof value === "string" && re.test(value) === (pattern[0] === "=~");
    };
  }
  const order = field.includes(".") ? take(/>=|<=|>|</)?.[0] : undefined;
  const op = order ?? need(/!=|=/, field.includes(".") ? "an operator such as =, != or >" : "=, !=, =~ or !~")[0];
  const number = field.includes(".") ? take(/\d+(?:\.\d+)?(?!\w)/) : undefined;
  if (number !== undefined) return test(op, Number(number[0]));
  if (order !== undefined) throw refusal("a number", at());
  return test(op, quoted());
};

/**
 * This function reads a query of the sample subset of TraceQL. It throws a `SampleProblem` at the first part that the
 * sample does not answer.
 */
const samplePlan = (query: string): SamplePlan => {
  const scanner = scannerOf(query, SAMPLE_SUBSET);
  const { at, take, need, refusal } = scanner;
  const readSet = (): SpanTest => {
    need(/\{/, "a span set { }");
    if (take(/\}/) !== undefined) return () => true;
    const tests = [readCondition(scanner)];
    while (take(/&&/) !== undefined) tests.push(readCondition(scanner));
    need(/\}/, "&& or }");
    return (span) => tests.every((test) => test(span));
  };
  const sets = [readSet()];
  while (take(/>(?![>=])/) !== undefined) sets.push(readSet());
  const select: string[] = [];
  if (take(/\|(?!\|)/) !== undefined) {
    need(/select\b/, "select");
    need(/\(/, "(");
    do select.push((take(INTRINSIC) ?? need(ATTRIBUTE, "a field such as name or span.key"))[0]);
    while (take(/,/) !== undefined);
    need(/\)/, ", or )");
  }
  if (at() < query.length) throw refusal(select.length > 0 ? "the end of the query" : "> or | select(...)", at());
  return { sets, select };
};

/** The span set of a trace: the spans of the last set, each with a parent in the set before it */
const spanSetOf = (sets: readonly SpanTest[], spans: readonly SpanRow[]): readonly SpanRow[] => {
  const [first, ...next] = sets;
  return next.reduce((parents: readonly SpanRow[], test) => {
    const ids = new Set(parents.map((s) => s.spanId));
    return spans.filter((s) => s.parentId !== null && ids.has(s.parentId) && test(s));
  }, spans.filter(first ?? (() => false)));
};

/**
 * The route `traceql` of the sample: the traces with a span set, the newest first. It refuses a query out of its subset
 * with a 400 answer that has the position, as a sink does. The text of the refusal says that the demo has no sink.
 */
export const sampleTraceql = (nowMs: number, traces: readonly (readonly SpanRow[])[], params: SinkParams): unknown => {
  const query = String(params["query"] ?? "");
  if (query.trim() === "") throw { problems: ["query must be a TraceQL query of 1 to 4096 characters"] } satisfies SampleProblem;
  const plan = samplePlan(query);
  const { since, until, limit, service } = sampleWindow(nowMs, params);
  const hidden = new Set(String(params["hidden"] ?? "").split(","));
  const setSpans = Number(params["spans"] ?? TRACEQL_SPANS);
  const inWindow: SpanTest = (s) => s.startMs >= since && s.startMs < until && (service === undefined || s.service === service);
  const visible = traces.map((all) => all.filter((s) => !hidden.has(s.service)).sort((a, b) => a.startMs - b.startMs));
  const found = visible.flatMap((spans) => {
    const set = spanSetOf(plan.sets, spans);
    if (!set.some(inWindow)) return [];
    const spanSet = set.slice(0, setSpans).map((s) => ({
      spanId: s.spanId,
      parentId: s.parentId,
      service: s.service,
      name: s.name,
      startMs: s.startMs,
      durationMs: s.durationMs,
      status: s.status,
      kind: s.kind,
      selected: Object.fromEntries(plan.select.map((field) => [field, valueOf(field, s) ?? null])),
    }));
    return [{ ...traceRowOf(spans), matched: set.length, spanSet, partial: false }];
  });
  return { traces: found.slice(0, limit), scannedSpans: visible.flat().length, scannedTraces: visible.length, complete: true };
};
