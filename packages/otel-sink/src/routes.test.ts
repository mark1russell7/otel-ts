import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as routes from "@mark1russell7/otel-sink/routes";
import * as root from "./index.ts";

describe("the entry ./routes", () => {
  it("has the route lists with no import, so a proxy reads them with no store and no server", () => {
    expect(readFileSync(new URL("./routes.ts", import.meta.url), "utf8")).not.toMatch(/^\s*import |\bfrom "|require\(/m);
    for (const [name, list] of Object.entries(routes)) {
      expect(new Set(list).size, name).toBe(list.length);
      expect(list.filter((route) => !/^(GET|POST|PUT|PATCH|DELETE) \/[^\s]*$/.test(route)), name).toEqual([]);
    }
    expect(Object.keys(routes)).toEqual(expect.arrayContaining(["ANNOTATION_ROUTES", "GRAFANA_ROUTES", "QUERY_ROUTES"]));
  });

  it("has the lists of the root entry", () => {
    for (const [name, list] of Object.entries(routes)) if (name in root) expect((root as Record<string, unknown>)[name], name).toBe(list);
  });
});
