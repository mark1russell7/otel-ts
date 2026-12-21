/**
 * The label filters of the details of a log record. A click on "filter for" or "filter out" of a value adds a label
 * filter to the LogQL query of the logs view. A sink reads a label as the service of the record or as one of its
 * attributes. LogQL has no `.` in a label name, thus the attribute `http.route` has the label `http_route`.
 */

/** The labels that read the service of a record, as in a sink */
const SERVICE_LABELS: ReadonlySet<string> = new Set(["service", "service_name"]);

/** The pattern of an attribute key that has a LogQL label: letters, digits, `_` and `.`, with no digit first */
const LABEL_KEY = /^[A-Za-z_][A-Za-z0-9_.]*$/;

/** The operator of a label filter: `=` keeps the records with the value, `!=` removes them */
export type FilterOp = "=" | "!=";

/** One label filter of a LogQL query */
export interface LabelFilter {
  readonly label: string;
  readonly op: FilterOp;
  readonly value: string;
}

/**
 * This function gives the LogQL label of an attribute key of a record, or `undefined` when no label reads the attribute.
 * A sink reads the label `a_b` as the attribute `a_b`, then as the attribute `a.b`. Thus a key with a `.` has no label
 * when the record also has the key with each `.` as a `_`. `keys` are all the attribute keys of the record.
 */
export const attributeLabel = (key: string, keys: readonly string[]): string | undefined => {
  if (!LABEL_KEY.test(key)) return undefined;
  const label = key.replaceAll(".", "_");
  if (SERVICE_LABELS.has(label)) return undefined;
  if (key === label) return label;
  // The sink reads the label with each `_` as a `.`: a key with `_` and `.` together is not one of the paths.
  if (key !== label.replaceAll("_", ".")) return undefined;
  return keys.includes(label) ? undefined : label;
};

/** This function gives the LogQL label of a resource key, or `undefined`. A sink reads only `service.name` of a resource. */
export const resourceLabel = (key: string): string | undefined => (key === "service.name" ? "service" : undefined);

/**
 * This function gives the text of an attribute value that a label filter can match, or `undefined`. A sink compares
 * the text of a string, an integer or a boolean. It does not compare an object, a list or null. SQLite writes the text
 * of a fraction with 15 digits, thus the text of a fraction in the browser does not always match it.
 */
export const filterValue = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return undefined;
};

/** This function gives the LogQL text of a label filter. The value is a string with the escapes of JSON. */
export const labelFilterText = (filter: LabelFilter): string => `${filter.label}${filter.op}${JSON.stringify(filter.value)}`;

/** This function gives the stream selector of a new query: the service, or all the services. */
export const selectorOf = (service: string): string => (service === "" ? '{service=~".+"}' : `{service=${JSON.stringify(service)}}`);

/**
 * This function adds a label filter to the end of a LogQL log query. An empty query gets the selector of `service`
 * first. The filter of the same label and value with the other operator goes out of the query. A query that has the
 * filter already does not change.
 */
export const withLabelFilter = (query: string | undefined, filter: LabelFilter, service: string): string => {
  const base = query === undefined || query.trim() === "" ? selectorOf(service) : query.trim();
  const stage = ` | ${labelFilterText(filter)}`;
  const opposite = ` | ${labelFilterText({ ...filter, op: filter.op === "=" ? "!=" : "=" })}`;
  const kept = base.split(opposite).join("");
  return kept.includes(stage) ? kept : `${kept}${stage}`;
};
