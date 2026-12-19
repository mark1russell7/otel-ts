/**
 * The model of the label browser of the LogQL mode. It gives the parameters of the route `names` for the labels of the
 * log records, the LogQL label of an attribute key and the stream selector of the picked values. It has no React and
 * no browser API, so the tests run it in Node.js.
 */
import { escapeRegExp } from "@mark1russell7/text";
import { readMetricNames, type MetricName } from "./metrics.ts";
import type { SinkParams, TimeRange } from "./model.ts";

/** The most keys or values that the label browser asks for. The sink answers at most 1000 rows. */
export const LABEL_LIMIT = 1000;

/** The label of the service of a record. The sink gives the services for this label. */
export const SERVICE_LABEL = "service";

/**
 * One attribute key or one value of a key, as the route `names` with `of=labels` gives it. It has the count of the
 * records, the time of the newest record and the services of the records.
 */
export type LabelRow = MetricName;

/**
 * This function gives the parameters of the route `names` for the labels of a time range. With no `label`, the sink
 * gives the attribute keys. With a `label`, it gives the values of that key. The label `service` gives the services.
 */
export const labelParams = (range: TimeRange, label?: string, service = ""): SinkParams => ({
  of: "labels",
  since: Math.floor(range.fromMs),
  until: Math.ceil(range.toMs),
  limit: LABEL_LIMIT,
  ...(label === undefined ? {} : { label }),
  ...(service === "" ? {} : { service }),
});

/**
 * This function decodes the answer of the route `names` with `of=labels`. The rows have the shape of the metric names.
 * It skips a row with no name.
 */
export const readLabelRows = (answer: unknown): readonly LabelRow[] => readMetricNames(answer);

/** The pattern of a label name of LogQL */
const LABEL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The label names that read the service of a record, not an attribute */
const SERVICE_NAMES: ReadonlySet<string> = new Set([SERVICE_LABEL, "service_name"]);

/**
 * This function gives the LogQL label of an attribute key. Each dot of the key becomes a `_`, because the sink reads
 * each `_` of a label as `_` or a dot. Thus `http.route` gives `http_route`. A key with another character that a label
 * cannot have gives `undefined`. A key whose label reads the service (`service.name`) also gives `undefined`.
 */
export const labelNameOf = (key: string): string | undefined => {
  const name = key.replaceAll(".", "_");
  return LABEL_NAME.test(name) && !SERVICE_NAMES.has(name) ? name : undefined;
};

/** The values that a reader picked for one label */
export interface LabelPick {
  /** The LogQL label, for example `service` or `http_route` */
  readonly label: string;
  readonly values: readonly string[];
}

/** The order of the labels in a selector: `service` first, then the order of the names */
const labelOrder = (a: string, b: string): number => Number(b === SERVICE_LABEL) - Number(a === SERVICE_LABEL) || (a < b ? -1 : a > b ? 1 : 0);

/**
 * This function gives the stream selector of the picked values. A label with one value gives `label="value"`. A label
 * with more values gives `label=~"a|b"`, with each special character of a pattern escaped. The labels are in the order
 * of `labelOrder`, and the values of a label in the order of their texts. No picked value gives an empty text.
 */
export const labelSelector = (picks: readonly LabelPick[]): string => {
  const values = new Map<string, Set<string>>();
  for (const pick of picks) for (const value of pick.values) values.set(pick.label, (values.get(pick.label) ?? new Set()).add(value));
  const matchers = [...values]
    .sort(([a], [b]) => labelOrder(a, b))
    .map(([label, set]) => {
      const sorted = [...set].sort();
      return sorted.length === 1 ? `${label}=${JSON.stringify(sorted[0])}` : `${label}=~${JSON.stringify(sorted.map(escapeRegExp).join("|"))}`;
    });
  return matchers.length === 0 ? "" : `{${matchers.join(", ")}}`;
};

/**
 * This function puts a stream selector into a query. It replaces the first `{ }` of the query that is not in a quoted
 * text, so the line filters and a range function stay. A query with no `{ }` gives the selector alone.
 */
export const withSelector = (query: string, selector: string): string => {
  let open = -1;
  for (let i = 0; i < query.length; i++) {
    const char = query[i];
    if (char === '"' || char === "`") {
      // A quoted text: `"` has escapes with `\`, and a back quote has none.
      for (i++; i < query.length && query[i] !== char; i++) if (char === '"' && query[i] === "\\") i++;
    } else if (open < 0 && char === "{") open = i;
    else if (open >= 0 && char === "}") return `${query.slice(0, open)}${selector}${query.slice(i + 1)}`;
  }
  return selector;
};
