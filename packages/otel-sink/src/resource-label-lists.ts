/** The lists of the resource labels for the Grafana routes. The store does not load this module: only a route reads the lists. */
import type { DatabaseSync } from "node:sqlite";
import { labelNameOf } from "./label-name.ts";
import { resourceLabels, resourceLabelText } from "./resource-labels.ts";
import { jsonPathOf } from "./tables.ts";

/**
 * This function gives the values of one resource label for the points from `startNs` to `endNs`, for the lists of the
 * Grafana routes. A label that is not in the setting has no value. SQLite gives each different value one time, and at most
 * `limit` values: a label with a new value for each process does not fill the memory.
 */
export const resourceLabelValues = (db: DatabaseSync, label: string, startNs: bigint, endNs: bigint, limit: number): string[] => {
  const key = resourceLabels(db).find((each) => labelNameOf(each) === label);
  if (key === undefined) return [];
  // The operator -> gives the JSON text of the value, so true and 1 stay different.
  return db
    .prepare(
      `SELECT DISTINCT r.attributes -> ? AS value FROM resources r
       WHERE r.id IN (SELECT p.resource_id FROM points p WHERE p.time_ns >= ? AND p.time_ns <= ?)
       AND ifnull(r.attributes ->> ?, '') <> '' LIMIT ?`,
    )
    .all(jsonPathOf(key), startNs, endNs, jsonPathOf(key), limit)
    .flatMap((row) => resourceLabelText(JSON.parse(String(row["value"]))) ?? []);
};

/** This function gives the resource labels that have a value in the points from `startNs` to `endNs`. One query reads the points one time for all the labels. */
export const resourceLabelNames = (db: DatabaseSync, startNs: bigint, endNs: bigint): string[] => {
  const keys = resourceLabels(db);
  if (keys.length === 0) return [];
  const found = db
    .prepare(
      `SELECT ${keys.map((_key, index) => `max(ifnull(r.attributes ->> ?, '') <> '') AS has${index}`).join(", ")} FROM resources r
       WHERE r.id IN (SELECT p.resource_id FROM points p WHERE p.time_ns >= ? AND p.time_ns <= ?)`,
    )
    .get(...keys.map(jsonPathOf), startNs, endNs);
  return keys.filter((_key, index) => Number(found?.[`has${index}`] ?? 0) === 1).map(labelNameOf);
};
