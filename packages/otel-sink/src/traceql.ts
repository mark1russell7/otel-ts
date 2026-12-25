/**
 * TraceQL queries over the spans of the store. The grammar of Grafana (`@grafana/lezer-traceql`) parses the query.
 * Then the query compiles to a plan: data, with no SQL. A pure function runs the plan on the spans of one trace. The
 * store read gives it the spans of each trace of the window.
 *
 * The sink supports a subset of TraceQL:
 * - span sets `{ }` with conditions on `name`, `status`, `kind`, `duration`, `statusMessage` and the attributes of the
 *   span and of its resource
 * - `&&`, `||` and `!` in a span set
 * - `&&`, `||`, `>` (child) and `|` between span sets
 * - `select`.
 *
 * A query with a different operation gets a `TraceqlError` with its position. As in Tempo, `&&` and `||` have one
 * precedence and group from the left, in a span set and between span sets.
 *
 * The access rule is an input: the spans of the services of `hidden` are not in the store for the query. A hidden span
 * matches no condition, is the parent of no span, and is not in the counts of a trace.
 */
import type { DatabaseSync } from "node:sqlite";
import { parser } from "@grafana/lezer-traceql";
import { errorType } from "@mark1russell7/otel-ts/error-kind";
import { ATTR_DB_COLLECTION_NAME, ATTR_DB_OPERATION_NAME, ATTR_DB_QUERY_SUMMARY, ATTR_DB_SYSTEM_NAME, ATTR_ERROR_TYPE, DB_SYSTEM_NAME_VALUE_SQLITE } from "@mark1russell7/otel-ts/semconv";
import { type Fields, readRecord } from "@mark1russell7/optional/read";
import { readTransaction } from "@mark1russell7/sqlite";
import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { idText, idValue } from "./ids.ts";
import { MAX_PATTERN, MAX_PROGRAM, MAX_QUERY } from "./logql.ts";
import type { TraceView, Window } from "./query.ts";
import { windowProblems } from "./query.ts";
import { hiddenFilter, nanosOf, re2Of, serviceFilter, serviceParam, sinceNs, tracesOf } from "./tables.ts";

/** The most span rows that one query reads in the walk of the window */
export const TRACEQL_SCAN_SPANS = 100_000;
/** The most traces that one query examines */
export const TRACEQL_SCAN_TRACES = 2_000;
/** The most spans of one trace that a query reads. A trace with more spans is partial. */
export const TRACEQL_TRACE_SPANS = 5_000;
/** The most spans of the span set of one trace in the answer */
export const TRACEQL_MAX_SET_SPANS = 100;
/** The default count of the spans of the span set of one trace in the answer */
export const TRACEQL_SET_SPANS = 3;
/** The most services of `hidden` */
export const TRACEQL_MAX_HIDDEN = 100;

/** A TraceQL query that the sink cannot run. `position` is the index of the first character of the problem in the query. */
export class TraceqlError extends Error {
  /** The index of the first character of the problem in the query, from 0 */
  readonly position: number;

  constructor(message: string, position: number) {
    super(`${message} (at position ${position})`);
    this.name = "TraceqlError";
    this.position = position;
  }
}

/** The intrinsic fields of a span that the sink supports */
export type TraceqlIntrinsic = "name" | "status" | "kind" | "duration" | "statusMessage";

/** A field of a span: an intrinsic, or an attribute of the span (`span.`), of its resource (`resource.`) or of the two (`.`) */
export type TraceqlField =
  | { readonly kind: "intrinsic"; readonly name: TraceqlIntrinsic }
  | { readonly kind: "attribute"; readonly scope: "any" | "span" | "resource"; readonly key: string };

/** The values of the intrinsic `status` */
export const TRACEQL_STATUSES = ["unset", "ok", "error"] as const;
/** The values of the intrinsic `kind`, in the order of the numbers of OTLP */
export const TRACEQL_KINDS = ["unspecified", "internal", "server", "client", "producer", "consumer"] as const;

/** A value of a query. The value of a duration is in nanoseconds. */
export type TraceqlStatic =
  | { readonly type: "string"; readonly value: string }
  | { readonly type: "number"; readonly value: number }
  | { readonly type: "duration"; readonly value: number }
  | { readonly type: "boolean"; readonly value: boolean }
  | { readonly type: "status"; readonly value: (typeof TRACEQL_STATUSES)[number] }
  | { readonly type: "kind"; readonly value: (typeof TRACEQL_KINDS)[number] }
  | { readonly type: "nil" };

/** The comparison operators */
export type TraceqlCompareOp = "=" | "!=" | ">" | ">=" | "<" | "<=" | "=~" | "!~";

/** A condition on one span */
export type TraceqlCondition =
  | { readonly op: "and" | "or"; readonly left: TraceqlCondition; readonly right: TraceqlCondition }
  | { readonly op: "not"; readonly operand: TraceqlCondition }
  | { readonly op: "compare"; readonly compare: TraceqlCompareOp; readonly field: TraceqlField; readonly value: TraceqlStatic }
  | { readonly op: "const"; readonly value: boolean };

/**
 * A span set expression. `filter` gives the spans that match its condition. `and` gives the spans of the two sides when
 * each side has a span, and else no span. `or` gives the spans of the two sides. `child` gives the spans of the right
 * side with a parent on the left side. `pipe` runs the right side on the spans of the left side.
 */
export type TraceqlSpanset =
  | { readonly op: "filter"; readonly where: TraceqlCondition }
  | { readonly op: "and" | "or" | "child" | "pipe"; readonly left: TraceqlSpanset; readonly right: TraceqlSpanset };

/** The compiled form of a TraceQL query: the span set expression, and the fields of `select` in the order of the query */
export interface TraceqlPlan {
  readonly spans: TraceqlSpanset;
  readonly select: readonly TraceqlField[];
}

/** A span as the evaluation of a plan reads it */
export interface TraceqlSpan {
  readonly spanId: string;
  readonly parentId: string | null;
  readonly service: string;
  readonly name: string;
  /** The kind of the span, as the number of OTLP */
  readonly kind: number;
  /** The status code of the span: 0 unset, 1 ok, 2 error */
  readonly status: number;
  readonly statusMessage: string;
  readonly durationNs: number;
  readonly attributes: { readonly [key: string]: unknown };
  /** The attributes of the resource of the span */
  readonly resource: { readonly [key: string]: unknown };
}

/** The window of a TraceQL query: the window of the other queries, the query and the inputs of the answer */
export interface TraceqlWindow extends Window {
  readonly query: string;
  /** The services that the reader must not see. Their spans are not in the store for the query. */
  readonly hidden?: readonly string[] | undefined;
  /** The most spans of the span set of each trace in the answer. The default is `TRACEQL_SET_SPANS`. */
  readonly spans?: number | undefined;
}

/** A span of the span set of a trace in the answer */
export interface TraceqlSpanView {
  readonly spanId: string;
  readonly parentId: string | null;
  readonly service: string;
  readonly name: string;
  readonly startMs: number;
  readonly durationMs: number;
  readonly status: number;
  readonly kind: number;
  /** The value of each field of `select`, by the text of the field. A missing value is null. */
  readonly selected: { readonly [field: string]: unknown };
}

/** A trace in the answer of a TraceQL query: the view of a trace search, and its span set */
export interface TraceqlTraceView extends TraceView {
  /** The count of the spans of the span set */
  readonly matched: number;
  /** The first spans of the span set, in the order of their start */
  readonly spanSet: readonly TraceqlSpanView[];
  /** True when the trace has more than `TRACEQL_TRACE_SPANS` spans. The query read the first of them only. */
  readonly partial: boolean;
}

/** The answer of a TraceQL query */
export interface TraceqlAnswer {
  /** The traces with a span set that is not empty and that has a span in the window, the newest first */
  readonly traces: readonly TraceqlTraceView[];
  /** The span rows that the walk of the window read */
  readonly scannedSpans: number;
  /** The traces that the query examined */
  readonly scannedTraces: number;
  /** False when a limit of the scan stopped the walk before the end of the window and before `limit` traces */
  readonly complete: boolean;
}

// The compile

type Node = ReturnType<typeof parser.parse>["topNode"];

/** The state of one compile: the query text */
interface Compile {
  readonly text: string;
}

/** A compiled span set pipeline: its span set, or null for `select` only, and its fields of `select` */
interface Pipeline {
  readonly set: TraceqlSpanset | null;
  readonly select: readonly TraceqlField[];
}

/** One side of a comparison */
type Operand = { readonly kind: "field"; readonly field: TraceqlField } | { readonly kind: "static"; readonly value: TraceqlStatic };

const childrenOf = (node: Node): Node[] => {
  const list: Node[] = [];
  for (let child = node.firstChild; child !== null; child = child.nextSibling) list.push(child);
  return list;
};

const sourceText = (c: Compile, node: Node): string => c.text.slice(node.from, node.to);

/** The error of a node that the grammar accepts and the sink cannot run */
const unsupported = (c: Compile, node: Node): TraceqlError => {
  const word = sourceText(c, node).trim().split(/[\s(]/)[0] ?? "";
  return new TraceqlError(`the sink does not support "${word.slice(0, 40)}"`, node.from);
};

const INTRINSICS: { readonly [text: string]: TraceqlIntrinsic } = {
  name: "name",
  "span:name": "name",
  status: "status",
  "span:status": "status",
  kind: "kind",
  "span:kind": "kind",
  duration: "duration",
  "span:duration": "duration",
  statusMessage: "statusMessage",
  "span:statusMessage": "statusMessage",
};

/** The type of the value of each intrinsic */
const INTRINSIC_TYPES: { readonly [name in TraceqlIntrinsic]: TraceqlStatic["type"] } = {
  name: "string",
  status: "status",
  kind: "kind",
  duration: "duration",
  statusMessage: "string",
};

const DURATION_UNITS: { readonly [unit: string]: number } = { ns: 1, us: 1e3, µs: 1e3, ms: 1e6, s: 1e9, m: 60e9, h: 3600e9 };
const DURATION = /^(\d+(?:\.\d+)?)(ns|us|µs|ms|s|m|h)$/;

/** The text of a string or a quoted identifier of TraceQL. The grammar has two escapes only: `\"` and `\\`. */
const unquote = (raw: string): string => (raw.startsWith("`") ? raw.slice(1, -1) : raw.slice(1, -1).replace(/\\(["\\])/g, "$1"));

const compileField = (c: Compile, node: Node): TraceqlField => {
  const text = sourceText(c, node).trim();
  if (node.name === "IntrinsicField") {
    const name = INTRINSICS[text];
    if (name === undefined) throw new TraceqlError(`the sink does not support the intrinsic "${text.slice(0, 40)}"`, node.from);
    return { kind: "intrinsic", name };
  }
  if (node.name !== "AttributeField") throw unsupported(c, node);
  const kids = childrenOf(node);
  const identifier = kids.at(-1);
  if (identifier?.name !== "Identifier" || kids.length > 2) throw unsupported(c, node);
  const scopeNode = kids.length === 2 ? kids[0] : undefined;
  const scope = scopeNode === undefined ? "any" : scopeNode.name === "Span" ? "span" : scopeNode.name === "Resource" ? "resource" : undefined;
  if (scope === undefined) throw new TraceqlError(`the sink does not support the scope "${sourceText(c, scopeNode!)}": use span. or resource.`, node.from);
  const raw = sourceText(c, identifier);
  return { kind: "attribute", scope, key: raw.startsWith('"') ? unquote(raw) : raw };
};

const staticOf = (c: Compile, node: Node): TraceqlStatic => {
  const [child] = childrenOf(node);
  const text = sourceText(c, node).trim();
  if (child === undefined) {
    if (text === "true" || text === "false") return { type: "boolean", value: text === "true" };
    if (text === "nil") return { type: "nil" };
    const status = TRACEQL_STATUSES.find((s) => s === text);
    if (status !== undefined) return { type: "status", value: status };
    const kind = TRACEQL_KINDS.find((k) => k === text);
    if (kind !== undefined) return { type: "kind", value: kind };
    throw unsupported(c, node);
  }
  if (child.name === "String") return { type: "string", value: unquote(text) };
  if (child.name === "Integer" || child.name === "Float") {
    const value = Number(text);
    if (!Number.isFinite(value)) throw new TraceqlError(`the number "${text.slice(0, 40)}" is too large`, node.from);
    return { type: "number", value };
  }
  if (child.name === "Duration") {
    const match = DURATION.exec(text);
    if (match === null) throw new TraceqlError(`the sink cannot read the duration "${text.slice(0, 40)}"`, node.from);
    const value = Math.round(Number(match[1]) * DURATION_UNITS[match[2]!]!);
    if (!Number.isSafeInteger(value)) throw new TraceqlError(`the duration "${text.slice(0, 40)}" is too long`, node.from);
    return { type: "duration", value };
  }
  throw unsupported(c, node);
};

const negate = (value: TraceqlStatic, position: number): TraceqlStatic => {
  if (value.type === "number" || value.type === "duration") return { type: value.type, value: value.value === 0 ? 0 : -value.value };
  throw new TraceqlError("a minus sign must come before a number or a duration", position);
};

/**
 * An expression of a span set filter, grouped again. In TraceQL, as in Tempo, `!` and `-` apply to the next operand
 * only. A comparison comes before `&&` and `||`. `&&` and `||` have one precedence, and each operator groups from the
 * left. Thus `.a || .b && .c` is `(.a || .b) && .c`: the grammar of Tempo has `%left AND OR` on one line.
 *
 * The grammar of Grafana gives `!` and `-` the lowest precedence: its tree of `.a = -1 && .b` is `.a = -(1 && .b)`. It
 * also gives `&&` a higher precedence than `||`. Thus the compile reads the parts of the tree in the order of the text,
 * and groups them again.
 */
type Term =
  | { readonly t: "leaf"; readonly at: number; readonly node: Node }
  | { readonly t: "group"; readonly at: number; readonly node: Node }
  | { readonly t: "not" | "minus"; readonly at: number; readonly operand: Term }
  | { readonly t: "compare"; readonly at: number; readonly op: Node; readonly left: Term; readonly right: Term }
  | { readonly t: "and" | "or"; readonly at: number; readonly left: Term; readonly right: Term };

/** A part of an expression in the order of the text: a prefix, an operator, or an operand */
type Part = { readonly p: "!" | "-"; readonly at: number } | { readonly p: "op"; readonly node: Node } | { readonly p: "operand"; readonly term: Term };

/** The parts of an expression. A parenthesized expression, a field and a value are operands. */
const partsOf = (c: Compile, node: Node, parts: Part[]): Part[] => {
  if (node.name !== "FieldExpression") throw unsupported(c, node);
  const kids = childrenOf(node);
  const [first, op, right] = kids;
  if (kids.length === 3 && op !== undefined && right !== undefined) {
    if (op.name !== "FieldOp" && op.name !== "And" && op.name !== "Or") throw unsupported(c, op);
    partsOf(c, first!, parts);
    parts.push({ p: "op", node: op });
    return partsOf(c, right, parts);
  }
  if (kids.length !== 1 || first === undefined) throw unsupported(c, node);
  const lead = c.text[node.from];
  if (first.name === "FieldExpression" && (lead === "!" || lead === "-")) {
    parts.push({ p: lead, at: node.from });
    return partsOf(c, first, parts);
  }
  parts.push({ p: "operand", term: { t: first.name === "FieldExpression" && lead === "(" ? "group" : "leaf", at: node.from, node: first } });
  return parts;
};

/** The term of an expression: its parts, grouped by the precedence of TraceQL */
const termOf = (c: Compile, node: Node): Term => {
  const parts = partsOf(c, node, []);
  let next = 0;
  const unary = (): Term => {
    // The grammar puts an operand or a prefix first, and after each prefix and each operator.
    const part = parts[next++]!;
    if (part.p === "operand") return part.term;
    if (part.p === "op") throw unsupported(c, part.node);
    return { t: part.p === "!" ? "not" : "minus", at: part.at, operand: unary() };
  };
  const binary = (of: () => Term, names: readonly string[], make: (op: Node, left: Term, right: Term) => Term) => (): Term => {
    let left = of();
    for (let part = parts[next]; part?.p === "op" && names.includes(part.node.name); part = parts[next]) {
      next++;
      left = make(part.node, left, of());
    }
    return left;
  };
  const compare = binary(unary, ["FieldOp"], (op, left, right) => ({ t: "compare", at: left.at, op, left, right }));
  const logic = binary(compare, ["And", "Or"], (op, left, right) => ({ t: op.name === "And" ? "and" : "or", at: left.at, left, right }));
  return logic();
};

const operandOf = (c: Compile, term: Term): Operand => {
  if (term.t === "group") return operandOf(c, termOf(c, term.node));
  if (term.t === "minus") {
    const inner = operandOf(c, term.operand);
    if (inner.kind === "static") return { kind: "static", value: negate(inner.value, term.at) };
  }
  if (term.t === "leaf" && (term.node.name === "IntrinsicField" || term.node.name === "AttributeField")) return { kind: "field", field: compileField(c, term.node) };
  if (term.t === "leaf" && term.node.name === "Static") return { kind: "static", value: staticOf(c, term.node) };
  if (term.t === "not") throw new TraceqlError("! applies to the next operand: put the comparison in parentheses after !", term.at);
  throw new TraceqlError("each side of a comparison must be a field or a value", term.at);
};

const FLIPPED: { readonly [op in TraceqlCompareOp]: TraceqlCompareOp } = { "=": "=", "!=": "!=", ">": "<", ">=": "<=", "<": ">", "<=": ">=", "=~": "=~", "!~": "!~" };
const COMPARE_OPS = new Set<string>(Object.keys(FLIPPED));

/** This function checks the types of a comparison, and throws a `TraceqlError` at `position` for a comparison that the sink cannot run. */
const checkCompare = (op: TraceqlCompareOp, field: TraceqlField, value: TraceqlStatic, position: number): void => {
  const problem = (message: string): TraceqlError => new TraceqlError(message, position);
  const ordered = op !== "=" && op !== "!=";
  if (value.type === "nil") {
    if (field.kind === "intrinsic") throw problem("nil compares with an attribute only");
    if (ordered) throw problem("nil takes = or != only");
    return;
  }
  if (op === "=~" || op === "!~") {
    if (value.type !== "string") throw problem(`${op} takes a string`);
    if (field.kind === "intrinsic" && INTRINSIC_TYPES[field.name] !== "string") throw problem(`${op} takes a field with text`);
    const re = re2Of(value.value, MAX_PATTERN, MAX_PROGRAM);
    if (typeof re === "string") throw problem(re);
    return;
  }
  if (field.kind === "intrinsic") {
    const type = INTRINSIC_TYPES[field.name];
    if (value.type !== type) throw problem(`${field.name} compares with a value of the type ${type}`);
    if ((type === "status" || type === "kind") && ordered) throw problem(`${field.name} takes = or != only`);
    return;
  }
  if (value.type !== "string" && value.type !== "number" && value.type !== "boolean") throw problem("an attribute compares with a string, a number, a boolean or nil");
  if (value.type === "boolean" && ordered) throw problem("a boolean takes = or != only");
};

const compareOf = (c: Compile, left: Term, opNode: Node, right: Term): TraceqlCondition => {
  const text = sourceText(c, opNode).trim();
  if (!COMPARE_OPS.has(text)) throw unsupported(c, opNode);
  const op = text as TraceqlCompareOp;
  const a = operandOf(c, left);
  const b = operandOf(c, right);
  if (a.kind === "field" && b.kind === "static") {
    checkCompare(op, a.field, b.value, right.at);
    return { op: "compare", compare: op, field: a.field, value: b.value };
  }
  if (a.kind === "static" && b.kind === "field") {
    if (op === "=~" || op === "!~") throw new TraceqlError(`the field must be on the left of ${op}`, left.at);
    checkCompare(FLIPPED[op], b.field, a.value, left.at);
    return { op: "compare", compare: FLIPPED[op], field: b.field, value: a.value };
  }
  throw new TraceqlError(a.kind === "field" ? "the sink cannot compare two fields" : "a comparison must have a field", left.at);
};

const termCondition = (c: Compile, term: Term): TraceqlCondition => {
  switch (term.t) {
    case "and":
    case "or":
      return { op: term.t, left: termCondition(c, term.left), right: termCondition(c, term.right) };
    case "not":
      return { op: "not", operand: termCondition(c, term.operand) };
    case "compare":
      return compareOf(c, term.left, term.op, term.right);
    case "group":
      return conditionOf(c, term.node);
    case "leaf":
      if (term.node.name === "Static") {
        const value = staticOf(c, term.node);
        if (value.type === "boolean") return { op: "const", value: value.value };
      }
      // A bare attribute is a condition: `{ .cache.hit }` is `{ .cache.hit = true }`.
      if (term.node.name === "AttributeField") return { op: "compare", compare: "=", field: compileField(c, term.node), value: { type: "boolean", value: true } };
  }
  throw new TraceqlError("a condition must be a comparison, an attribute or true or false", term.at);
};

const conditionOf = (c: Compile, node: Node): TraceqlCondition => termCondition(c, termOf(c, node));

const selectOf = (c: Compile, node: Node): TraceqlField[] =>
  childrenOf(node).flatMap((child) => {
    if (child.name === "SelectArgs") return selectOf(c, child);
    const [field, ...more] = childrenOf(child);
    if (child.name !== "FieldExpression" || field === undefined || more.length > 0 || (field.name !== "IntrinsicField" && field.name !== "AttributeField"))
      throw new TraceqlError("select takes fields only", child.from);
    return [compileField(c, field)];
  });

/** One element of a span set pipeline: a span set filter or a `select` */
const elementOf = (c: Compile, node: Node): Pipeline => {
  if (node.name === "SpansetFilter") {
    const condition = childrenOf(node).find((child) => child.name === "FieldExpression");
    return { set: { op: "filter", where: condition === undefined ? { op: "const", value: true } : conditionOf(c, condition) }, select: [] };
  }
  if (node.name === "SelectOperation") {
    const args = childrenOf(node).find((child) => child.name === "SelectArgs");
    if (args === undefined) throw new TraceqlError("select takes one or more fields", node.from);
    return { set: null, select: selectOf(c, args) };
  }
  throw unsupported(c, node);
};

/** The pipeline of `left | right` */
const piped = (left: Pipeline, right: Pipeline, position: number): Pipeline => {
  if (left.set === null) throw new TraceqlError("a pipeline must start with a span set", position);
  return { set: right.set === null ? left.set : { op: "pipe", left: left.set, right: right.set }, select: [...left.select, ...right.select] };
};

/** The operators between span sets, other than `&&`, `||` and `|`, that the sink supports */
const OPERATORS: { readonly [name: string]: "child" } = { Gt: "child" };

/** The operators between span sets that have one precedence in Tempo */
const LOGIC = new Map<string, "and" | "or">([
  ["And", "and"],
  ["Or", "or"],
]);

/** A chain of `&&` and `||` between span sets: its operands and its operators, in the order of the text */
interface Chain {
  readonly operands: Node[];
  readonly operators: ("and" | "or")[];
}

/** This function adds the operands and the operators of a chain to `chain`. A group in parentheses is one operand. */
const chainOf = (node: Node, chain: Chain): Chain => {
  const kids = childrenOf(node);
  const [left, opNode, right] = kids;
  const op = opNode === undefined ? undefined : LOGIC.get(opNode.name);
  if (node.name !== "SpansetPipelineExpression" || kids.length !== 3 || left === undefined || right === undefined || op === undefined) {
    chain.operands.push(node);
    return chain;
  }
  chainOf(left, chain);
  chain.operators.push(op);
  return chainOf(right, chain);
};

/**
 * A chain of `&&` and `||` between span sets, grouped again. Tempo gives `&&` and `||` one precedence and groups them
 * from the left. Thus `{ a } || { b } && { c }` is `({ a } || { b }) && { c }`. In the two grammars, `>` binds more
 * tightly than `&&` and `||`, and `|` binds less tightly.
 *
 * The grammar of Grafana gives `&&` a higher precedence than `||`. Its tree of the same query is
 * `{ a } || ({ b } && { c })`. Thus the compile reads the operands of the chain in the order of the text, and groups
 * them again from the left.
 */
const logicOf = (c: Compile, node: Node): Pipeline => {
  const { operands, operators } = chainOf(node, { operands: [], operators: [] });
  const [first, ...rest] = operands;
  if (first === undefined) throw unsupported(c, node);
  return rest.reduce((left, rightNode, i) => {
    const right = pipelineOf(c, rightNode);
    if (left.set === null || right.set === null) throw new TraceqlError("select must come after |", (left.set === null ? first : rightNode).from);
    return { set: { op: operators[i]!, left: left.set, right: right.set }, select: [...left.select, ...right.select] };
  }, pipelineOf(c, first));
};

const pipelineOf = (c: Compile, node: Node): Pipeline => {
  if (node.name === "SpansetPipeline") {
    const elements = childrenOf(node).filter((child) => child.name !== "Pipe");
    const [first, ...rest] = elements;
    if (first === undefined) throw unsupported(c, node);
    return rest.reduce((left, element) => piped(left, elementOf(c, element), first.from), elementOf(c, first));
  }
  if (node.name !== "SpansetPipelineExpression" && node.name !== "WrappedSpansetPipeline") throw unsupported(c, node);
  const kids = childrenOf(node);
  if (kids.length === 1) return pipelineOf(c, kids[0]!);
  if (kids.length === 3) {
    const [leftNode, opNode, rightNode] = kids as [Node, Node, Node];
    if (LOGIC.has(opNode.name)) return logicOf(c, node);
    const left = pipelineOf(c, leftNode);
    const right = pipelineOf(c, rightNode);
    if (opNode.name === "Pipe") return piped(left, right, leftNode.from);
    const op = OPERATORS[opNode.name];
    if (op === undefined) throw new TraceqlError(`the sink does not support the operator "${sourceText(c, opNode)}"`, opNode.from);
    if (left.set === null || right.set === null) throw new TraceqlError("select must come after |", (left.set === null ? leftNode : rightNode).from);
    return { set: { op, left: left.set, right: right.set }, select: [...left.select, ...right.select] };
  }
  if (kids.length === 2) {
    // An operator with no node of its own, for example `~`
    const [leftNode, rightNode] = kids as [Node, Node];
    const between = c.text.slice(leftNode.to, rightNode.from);
    const operator = between.trim();
    throw new TraceqlError(`the sink does not support the operator "${operator}"`, leftNode.to + between.indexOf(operator));
  }
  throw unsupported(c, node);
};

/**
 * This function compiles a TraceQL query to a plan. It throws a `TraceqlError` with the position of the problem in two
 * cases: the query does not parse, or the sink cannot run the query.
 */
export const compileTraceql = (query: string): TraceqlPlan => {
  if (query.length > MAX_QUERY) throw new TraceqlError(`the query must have at most ${MAX_QUERY} characters`, MAX_QUERY);
  const tree = parser.parse(query);
  let bad: number | undefined;
  tree.iterate({
    enter: (node) => {
      if (bad !== undefined) return false;
      if (node.type.isError) bad = node.from;
      return undefined;
    },
  });
  if (bad !== undefined) throw new TraceqlError("the query is not valid TraceQL", bad);
  const c: Compile = { text: query };
  const top = tree.topNode.firstChild;
  if (top === null || top.nextSibling !== null) throw new TraceqlError("the query is not valid TraceQL", 0);
  const pipeline = pipelineOf(c, top);
  if (pipeline.set === null) throw new TraceqlError("a pipeline must start with a span set", top.from);
  const seen = new Set<string>();
  const select = pipeline.select.filter((field) => {
    const text = traceqlFieldText(field);
    if (seen.has(text)) return false;
    seen.add(text);
    return true;
  });
  return { spans: pipeline.set, select };
};

// The text of a plan

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
/** The words that the grammar reads as a scope, thus not as an identifier */
const SCOPE_WORDS = new Set(["span", "resource", "event", "link", "instrumentation", "parent", "trace"]);

const quote = (text: string): string => `"${text.replace(/["\\]/g, (ch) => `\\${ch}`)}"`;

/** This function gives the TraceQL text of a field. */
export const traceqlFieldText = (field: TraceqlField): string => {
  if (field.kind === "intrinsic") return field.name;
  const plain = IDENTIFIER.test(field.key) && !field.key.split(".").some((part) => SCOPE_WORDS.has(part));
  return `${field.scope === "any" ? "" : field.scope}.${plain ? field.key : quote(field.key)}`;
};

/**
 * The decimal text of a finite number with no exponent: TraceQL has no exponent. The digits are the digits of the
 * shortest text of the number, thus the text gives the same number again.
 */
const numberText = (value: number): string => {
  const text = String(Math.abs(value));
  const match = /^(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  const digits = match === null ? "" : match[1]! + (match[2] ?? "");
  const exponent = match === null ? 0 : Number(match[3]);
  const plain = match === null ? text : exponent < 0 ? `0.${"0".repeat(-exponent - 1)}${digits}` : digits + "0".repeat(exponent - digits.length + 1);
  return value < 0 ? `-${plain}` : plain;
};

/**
 * The TraceQL literal of a duration, for example `1.5ms`: the largest unit that divides it with no rest. It stays here,
 * and not in `@mark1russell7/quantity`. That package writes a
 * rounded text with a space for a person, and TraceQL reads no such text back.
 */
const durationText = (nanos: number): string => {
  const size = Math.abs(nanos);
  const unit = (["h", "m", "s", "ms", "us"] as const).find((u) => size !== 0 && size % DURATION_UNITS[u]! === 0) ?? "ns";
  return `${nanos < 0 ? "-" : ""}${numberText(size / DURATION_UNITS[unit]!)}${unit}`;
};

const staticText = (value: TraceqlStatic): string => {
  switch (value.type) {
    case "string":
      return quote(value.value);
    case "number":
      return numberText(value.value);
    case "duration":
      return durationText(value.value);
    case "nil":
      return "nil";
    default:
      return String(value.value);
  }
};

const conditionText = (condition: TraceqlCondition): string => {
  switch (condition.op) {
    case "const":
      return String(condition.value);
    case "compare":
      return `${traceqlFieldText(condition.field)} ${condition.compare} ${staticText(condition.value)}`;
    case "not":
      return `!(${conditionText(condition.operand)})`;
    default: {
      const side = (c: TraceqlCondition): string => (c.op === "and" || c.op === "or" ? `(${conditionText(c)})` : conditionText(c));
      return `${side(condition.left)} ${condition.op === "and" ? "&&" : "||"} ${side(condition.right)}`;
    }
  }
};

const SET_SYMBOLS = { and: "&&", or: "||", child: ">", pipe: "|" } as const;

const spansetText = (set: TraceqlSpanset): string => {
  if (set.op === "filter") return set.where.op === "const" && set.where.value ? "{ }" : `{ ${conditionText(set.where)} }`;
  const side = (s: TraceqlSpanset): string => (s.op === "filter" ? spansetText(s) : `(${spansetText(s)})`);
  return `${side(set.left)} ${SET_SYMBOLS[set.op]} ${side(set.right)}`;
};

/** This function gives the TraceQL text of a plan. `compileTraceql` of the text gives the same plan. */
export const traceqlText = (plan: TraceqlPlan): string =>
  spansetText(plan.spans) + (plan.select.length === 0 ? "" : ` | select(${plan.select.map(traceqlFieldText).join(", ")})`);

// The evaluation of a plan

/** The value of a field of a span, or undefined when the span does not have the field */
export const traceqlValue = (field: TraceqlField, span: TraceqlSpan): unknown => {
  if (field.kind === "intrinsic") {
    switch (field.name) {
      case "name":
        return span.name;
      case "status":
        return TRACEQL_STATUSES[span.status];
      case "kind":
        return TRACEQL_KINDS[span.kind];
      case "duration":
        return span.durationNs;
      case "statusMessage":
        return span.statusMessage;
    }
  }
  const own = (record: { readonly [key: string]: unknown }): unknown => (Object.hasOwn(record, field.key) ? (record[field.key] ?? undefined) : undefined);
  const ofResource = (): unknown => (field.key === "service.name" ? span.service : own(span.resource));
  if (field.scope === "span") return own(span.attributes);
  if (field.scope === "resource") return ofResource();
  return own(span.attributes) ?? ofResource();
};

const ordered = (op: TraceqlCompareOp, a: string | number, b: string | number): boolean => {
  switch (op) {
    case "=":
      return a === b;
    case "!=":
      return a !== b;
    case ">":
      return a > b;
    case ">=":
      return a >= b;
    case "<":
      return a < b;
    case "<=":
      return a <= b;
    default:
      return false;
  }
};

/**
 * This function tells whether a span matches a condition. The logic has two values: a comparison with a missing field
 * or with a value of a different type is false, also for `!=`. `= nil` is true for a missing attribute, and `!= nil`
 * for an attribute that the span has. `=~` and `!~` match the whole text, with the syntax of RE2.
 */
export const traceqlHolds = (condition: TraceqlCondition, span: TraceqlSpan): boolean => {
  switch (condition.op) {
    case "const":
      return condition.value;
    case "and":
      return traceqlHolds(condition.left, span) && traceqlHolds(condition.right, span);
    case "or":
      return traceqlHolds(condition.left, span) || traceqlHolds(condition.right, span);
    case "not":
      return !traceqlHolds(condition.operand, span);
    case "compare": {
      const value = traceqlValue(condition.field, span);
      const expected = condition.value;
      const op = condition.compare;
      if (expected.type === "nil") return op === "=" ? value === undefined : value !== undefined;
      if (op === "=~" || op === "!~") {
        if (typeof value !== "string" || expected.type !== "string") return false;
        const re = re2Of(expected.value, MAX_PATTERN, MAX_PROGRAM);
        return typeof re !== "string" && re.matches(value) === (op === "=~");
      }
      if (expected.type === "boolean") return typeof value === "boolean" && ordered(op, Number(value), Number(expected.value));
      if (expected.type === "number" || expected.type === "duration") return typeof value === "number" && ordered(op, value, expected.value);
      return typeof value === "string" && ordered(op, value, expected.value);
    }
  }
};

/** The spans of `spans` that are in `a` or in `b`, in the order of `spans` */
const union = <S>(spans: readonly S[], a: readonly S[], b: readonly S[]): S[] => {
  const members = new Set<S>([...a, ...b]);
  return spans.filter((span) => members.has(span));
};

/** This function gives the span set of an expression on the spans of one trace, in the order of `spans`. */
export const traceqlSpans = <S extends TraceqlSpan>(set: TraceqlSpanset, spans: readonly S[]): S[] => {
  switch (set.op) {
    case "filter":
      return spans.filter((span) => traceqlHolds(set.where, span));
    case "pipe":
      return traceqlSpans(set.right, traceqlSpans(set.left, spans));
    case "or":
      return union(spans, traceqlSpans(set.left, spans), traceqlSpans(set.right, spans));
    case "and": {
      const left = traceqlSpans(set.left, spans);
      if (left.length === 0) return [];
      const right = traceqlSpans(set.right, spans);
      return right.length === 0 ? [] : union(spans, left, right);
    }
    case "child": {
      const parents = new Set(traceqlSpans(set.left, spans).map((span) => span.spanId));
      return traceqlSpans(set.right, spans).filter((span) => span.parentId !== null && parents.has(span.parentId));
    }
  }
};

/** The conditions of the filters of an expression. Each span of a span set matches one of them. */
export const traceqlLeaves = (set: TraceqlSpanset): TraceqlCondition[] => (set.op === "filter" ? [set.where] : [...traceqlLeaves(set.left), ...traceqlLeaves(set.right)]);

// The store read

/** This function gives the problems of a window of a TraceQL query. The receiver answers a window with problems with 400. */
export const traceqlWindowProblems = (window: TraceqlWindow): string[] => {
  const problems = windowProblems(window);
  if (window.query.trim() === "" || window.query.length > MAX_QUERY) problems.push(`query must be a TraceQL query of 1 to ${MAX_QUERY} characters`);
  if (window.spans !== undefined && !(Number.isSafeInteger(window.spans) && window.spans >= 1 && window.spans <= TRACEQL_MAX_SET_SPANS))
    problems.push(`spans must be a whole number from 1 to ${TRACEQL_MAX_SET_SPANS}`);
  const hidden = window.hidden ?? [];
  if (hidden.length > TRACEQL_MAX_HIDDEN || hidden.some((service) => service === "")) problems.push(`hidden must be at most ${TRACEQL_MAX_HIDDEN} service names, each not empty`);
  return problems;
};

/** A span of the store, with the times of its view */
interface StoredSpan extends TraceqlSpan {
  readonly startMs: number;
  readonly durationMs: number;
  /** True when the span starts in the window and has the service of the window */
  readonly inWindow: boolean;
}

type Row = Record<string, unknown>;

/** The fields of a JSON text of a column. A text that does not give a record gives no fields. */
const jsonFieldsOf = (text: unknown): Fields => (typeof text === "string" ? (readRecord(JSON.parse(text)) ?? {}) : {});

/** The span of a row. It reads the JSON of the attributes only when the evaluation asks for them. */
const spanOf = (row: Row): StoredSpan => {
  let attributes: { readonly [key: string]: unknown } | undefined;
  let resource: { readonly [key: string]: unknown } | undefined;
  return {
    spanId: String(row["spanId"]),
    parentId: row["parentId"] === null || row["parentId"] === "" ? null : String(row["parentId"]),
    service: String(row["service"]),
    name: String(row["name"]),
    kind: Number(row["kind"] ?? 0),
    status: Number(row["status"]),
    statusMessage: row["statusMessage"] === null ? "" : String(row["statusMessage"]),
    durationNs: Number(row["durationNs"]),
    startMs: Number(row["startMs"]),
    durationMs: Number(row["durationMs"]),
    inWindow: Number(row["inWindow"]) === 1,
    get attributes() {
      return (attributes ??= jsonFieldsOf(row["attributes"]));
    },
    get resource() {
      return (resource ??= jsonFieldsOf(row["resource"]));
    },
  };
};

const COLUMNS = `${idText("s.span_id")} AS spanId, ${idText("s.parent_id")} AS parentId, s.service, s.name, s.kind, s.status, s.status_message AS statusMessage,
  s.end_ns - s.start_ns AS durationNs, s.start_ns / 1000000 AS startMs, (s.end_ns - s.start_ns) / 1e6 AS durationMs, s.attributes,
  r.attributes AS resource`;

/** The largest integer of SQLite: the end of a window with no `until` */
const NO_END = 9_223_372_036_854_775_807n;

const viewOf = (span: StoredSpan, select: readonly TraceqlField[]): TraceqlSpanView => ({
  spanId: span.spanId,
  parentId: span.parentId,
  service: span.service,
  name: span.name,
  startMs: span.startMs,
  durationMs: span.durationMs,
  status: span.status,
  kind: span.kind,
  selected: Object.fromEntries(select.map((field) => [traceqlFieldText(field), traceqlValue(field, span) ?? null])),
});

/** The span set of one trace that matches */
interface Match {
  readonly set: readonly StoredSpan[];
  readonly partial: boolean;
}

const run = (db: DatabaseSync, window: TraceqlWindow, plan: TraceqlPlan): TraceqlAnswer => {
  const hidden = window.hidden ?? [];
  const walkCut = hiddenFilter(hidden, "s.service");
  const walk = db.prepare(
    `SELECT ${idText("s.trace_id")} AS traceId, ${COLUMNS}, 1 AS inWindow FROM spans s LEFT JOIN resources r ON r.id = s.resource_id
     WHERE s.start_ns >= ?${serviceFilter(window, "s.start_ns")}${walkCut.sql} ORDER BY s.start_ns DESC`,
  );
  const traceCut = hiddenFilter(hidden, "s.service");
  const serviceTest = window.service === undefined ? "" : " AND s.service = ?";
  const traceRead = db.prepare(
    `SELECT ${COLUMNS}, (s.start_ns >= ? AND s.start_ns < ?${serviceTest}) AS inWindow FROM spans s LEFT JOIN resources r ON r.id = s.resource_id
     WHERE s.trace_id = ?${traceCut.sql} ORDER BY s.start_ns, s.span_id LIMIT ?`,
  );
  const leaves = traceqlLeaves(plan.spans);
  const seen = new Set<string>();
  const matches = new Map<string, Match>();
  let scannedSpans = 0;
  let complete = true;
  for (const row of walk.iterate(sinceNs(window), ...serviceParam(window), ...walkCut.params)) {
    if (scannedSpans >= TRACEQL_SCAN_SPANS || seen.size >= TRACEQL_SCAN_TRACES) {
      complete = false;
      break;
    }
    scannedSpans++;
    const traceId = String(row["traceId"]);
    if (seen.has(traceId)) continue;
    const span = spanOf(row);
    // Each span of a span set matches a leaf. Thus a trace with no span in the window that matches a leaf has no
    // span set with a span in the window, and the query does not read it.
    if (!leaves.some((leaf) => traceqlHolds(leaf, span))) continue;
    seen.add(traceId);
    const rows = traceRead.all(
      sinceNs(window),
      window.untilMs === undefined ? NO_END : nanosOf(window.untilMs),
      ...(window.service === undefined ? [] : [window.service]),
      idValue(traceId),
      ...traceCut.params,
      TRACEQL_TRACE_SPANS + 1,
    );
    const spans = rows.slice(0, TRACEQL_TRACE_SPANS).map(spanOf);
    const set = traceqlSpans(plan.spans, spans);
    if (set.some((s) => s.inWindow)) matches.set(traceId, { set, partial: rows.length > TRACEQL_TRACE_SPANS });
    if (matches.size >= window.limit) break;
  }
  const setSpans = window.spans ?? TRACEQL_SET_SPANS;
  const traces = tracesOf(db, [...matches.keys()], hidden).map((view): TraceqlTraceView => {
    const match = matches.get(view.traceId)!;
    return { ...view, matched: match.set.length, spanSet: match.set.slice(0, setSpans).map((span) => viewOf(span, plan.select)), partial: match.partial };
  });
  return { traces, scannedSpans, scannedTraces: seen.size, complete };
};

const tracer = () => trace.getTracer("@mark1russell7/otel-sink");

/**
 * This function runs a TraceQL query on the store. It gives the traces of the window with a span set that is not
 * empty and that has a span in the window, the newest first, up to `window.limit` traces. The spans of the services of
 * `window.hidden` are not in the store for the query. Each query is one span `traceql spans` with the names of the
 * semantic conventions of databases. It throws a `TraceqlError` for a query that the sink cannot run.
 */
export const traceql = (db: DatabaseSync, window: TraceqlWindow): TraceqlAnswer =>
  tracer().startActiveSpan(
    "traceql spans",
    {
      kind: SpanKind.CLIENT,
      attributes: {
        [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_NAME_VALUE_SQLITE,
        [ATTR_DB_OPERATION_NAME]: "traceql",
        [ATTR_DB_COLLECTION_NAME]: "spans",
        [ATTR_DB_QUERY_SUMMARY]: "traceql spans",
      },
    },
    (span) => {
      try {
        const plan = compileTraceql(window.query);
        const answer = readTransaction(db, () => run(db, window, plan));
        span.setAttributes({
          "otel_sink.traceql.traces": answer.traces.length,
          "otel_sink.traceql.scanned_spans": answer.scannedSpans,
          "otel_sink.traceql.scanned_traces": answer.scannedTraces,
          "otel_sink.traceql.complete": answer.complete,
        });
        return answer;
      } catch (error) {
        span.setAttribute(ATTR_ERROR_TYPE, errorType(error));
        span.recordException(error instanceof Error ? error : String(error));
        span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        span.end();
      }
    },
  );
