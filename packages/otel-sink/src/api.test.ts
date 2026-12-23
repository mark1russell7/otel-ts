import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { QUERY_ROUTES, RECEIVER_ROUTES, WRITE_ROUTES } from "./api.ts";

/**
 * Each response of the sink goes through `handle` of the service. Thus the drain of a shutdown waits for each export
 * and each query. A raw mount that writes its own response is outside the request tracking.
 */
const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "api.ts"), "utf8");

describe("the API of the sink", () => {
  it("writes no raw response", () => {
    expect(source).not.toMatch(/\.writeHead\(|ServerResponse/);
  });

  it("mounts only the receiver, the query routes, the annotations API, the silences, the write routes and the Grafana APIs, each one through handle", () => {
    const mounts = [...source.matchAll(/http\.mount\(\s*(\w+)\(/g)].map((match) => match[1]);
    expect(mounts.length).toBe(4 + QUERY_ROUTES.length + WRITE_ROUTES.length);
    expect(new Set(mounts)).toEqual(new Set(["receiver", "query", "annotationApi", "silenceApi", "retirement", "grafana"]));
    expect(source).toMatch(/export const annotationApi = [^]*?handle<JsonReply>\("annotations"/);
    expect(source).toMatch(/export const silenceApi = [^]*?handle<JsonReply>\("silences"/);
    expect(source).toMatch(/export const grafana = [^]*?handle<GrafanaReply>\(\s*"grafana"/);
    expect(source).toMatch(/export const receiver = [^]*?handle<JsonReply>\("receiver"/);
    expect(source).toMatch(/const query = [^]*?handle<JsonReply>\(\s*"api"/);
    expect(source).toMatch(/const retirement = [^]*?handle<JsonReply>\("api"/);
  });

  it("declares the write routes, none of them idempotent", () => {
    expect(WRITE_ROUTES).toEqual(["POST /api/trace-shape/retired"]);
    expect(source).toMatch(/for \(const route of WRITE_ROUTES\) api\.route\(route, \{ idempotent: false \}\)/);
  });

  it("declares the routes of the receiver, none of them idempotent", () => {
    expect(RECEIVER_ROUTES).toEqual(["POST /v1/traces", "POST /v1/logs", "POST /v1/metrics", "POST /v1development/profiles"]);
    expect(source).toMatch(/for \(const route of RECEIVER_ROUTES\) received\.route\(route, \{ idempotent: false \}\)/);
  });
});
