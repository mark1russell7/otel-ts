/**
 * The resource attributes that are labels of a PromQL series, for example `host.name`.
 *
 * A series of the store has the service and the attributes of its points as labels. Two computers that run the same
 * service send points with the same labels, thus PromQL reads them as one series. With `host.name` in this list, each
 * computer has its own series, as with `promote_resource_attributes` of Prometheus.
 *
 * The list is a setting of one connection. `openStore` sets it, thus each PromQL query on the store has the same labels:
 * the API, the Grafana routes and the alert rules.
 */
import type { DatabaseSync } from "node:sqlite";
import { labelNameOf } from "./logql.ts";

/** The labels that each series has from its own columns. No resource attribute can take one of these names. */
const OWN_LABELS: readonly string[] = ["__name__", "service", "le"];

/** The most resource attributes that are labels. Each one makes the text of the labels of each point longer. */
export const MAX_RESOURCE_LABELS = 10;

/** The most resources with their labels in memory, for one connection */
const MAX_KNOWN = 1000;

/** This function gives the problems of a list of resource attributes. `openStore` refuses a list with problems. */
export const resourceLabelProblems = (keys: readonly string[]): string[] => {
  const problems: string[] = [];
  if (keys.length > MAX_RESOURCE_LABELS) problems.push(`at most ${MAX_RESOURCE_LABELS} resource attributes can be labels: ${keys.length}`);
  const seen = new Map<string, string>();
  for (const key of keys) {
    const label = labelNameOf(key);
    const other = seen.get(label);
    if (!/^[A-Za-z_]/.test(label)) problems.push(`${JSON.stringify(key)} gives no label name: start it with a letter or _`);
    else if (OWN_LABELS.includes(label)) problems.push(`${JSON.stringify(key)} gives the label ${label}, which each series has from its own columns`);
    else if (other !== undefined) problems.push(`${JSON.stringify(other)} and ${JSON.stringify(key)} give the same label ${label}`);
    seen.set(label, key);
  }
  return problems;
};

/** This function gives the list of a text with a comma between two resource attributes, for example the value of `SINK_RESOURCE_LABELS`. */
export const resourceLabelsOf = (text: string | undefined): string[] => (text ?? "").split(",").map((key) => key.trim()).filter((key) => key !== "");

const settings = new WeakMap<DatabaseSync, readonly string[]>();

/** This function sets the resource attributes that are labels on a connection. It throws a `RangeError` for a list with problems. */
export const setResourceLabels = (db: DatabaseSync, keys: readonly string[]): void => {
  const problems = resourceLabelProblems(keys);
  if (problems.length > 0) throw new RangeError(`the resource labels have problems: ${problems.join("; ")}`);
  settings.set(db, [...keys]);
};

/** This function gives the resource attributes that are labels on a connection. The default is none. */
export const resourceLabels = (db: DatabaseSync): readonly string[] => settings.get(db) ?? [];

/** This function gives the labels of one resource from the JSON text of its attributes. An attribute that the resource does not have, or an empty one, gives no label. */
export const labelsOfResource = (keys: readonly string[], attributes: unknown): Readonly<Record<string, string>> => {
  const labels: Record<string, string> = {};
  if (typeof attributes !== "string") return labels;
  const parsed = JSON.parse(attributes) as Readonly<Record<string, unknown>>;
  for (const key of keys) {
    const value = Object.hasOwn(parsed, key) ? parsed[key] : undefined;
    if (value === undefined || value === null || value === "") continue;
    labels[labelNameOf(key)] = typeof value === "string" ? value : JSON.stringify(value);
  }
  return labels;
};

/** This function gives `labelsOfResource` with a memory: a query reads the same few resources for each of its points. */
export const resourceLabelReader = (keys: readonly string[]): ((attributes: unknown) => Readonly<Record<string, string>>) => {
  const known = new Map<unknown, Readonly<Record<string, string>>>();
  return (attributes) => {
    const found = known.get(attributes);
    if (found !== undefined) return found;
    if (known.size >= MAX_KNOWN) known.clear();
    const labels = labelsOfResource(keys, attributes);
    known.set(attributes, labels);
    return labels;
  };
};

/** This function gives the labels of each resource with a point from `startNs` to `endNs`, for the lists of the Grafana routes. */
export const resourceLabelsIn = (db: DatabaseSync, startNs: bigint, endNs: bigint): Readonly<Record<string, string>>[] => {
  const keys = resourceLabels(db);
  if (keys.length === 0) return [];
  return db
    .prepare("SELECT r.attributes AS attributes FROM resources r WHERE r.id IN (SELECT p.resource_id FROM points p WHERE p.time_ns >= ? AND p.time_ns <= ?)")
    .all(startNs, endNs)
    .map((row) => labelsOfResource(keys, row["attributes"]));
};
