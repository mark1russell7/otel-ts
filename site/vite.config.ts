import { readFileSync } from "node:fs";
import { commitTime, siteKpi, siteShell } from "@mark1russell7/site-pages/vite";
import { defineConfig } from "vite";
import { QUERY_ROUTES } from "../packages/otel-sink/src/routes.ts";

/** This function gives the name and the version of a package of the repository, for the engines of `kpi.json`. */
const engine = (folder: string): { name: string; version: string } => {
  const manifest = JSON.parse(readFileSync(new URL(`../${folder}package.json`, import.meta.url), "utf8")) as { name: string; version: string };
  return { name: manifest.name, version: manifest.version };
};

// The site has one page: the live lab. The deploy adds `status/` and `releases/`.
// `kpi.json` holds the measures of the project. Each count comes from the source, so its time is the time of the commit.
export default defineConfig({
  plugins: [
    siteShell({ themeKey: "otel-ts-theme" }),
    siteKpi(() => ({
      project: "observability",
      at: commitTime(),
      measures: [{ id: "sink-query-routes", value: QUERY_ROUTES.length, unit: "routes" }],
      engines: [engine(""), engine("packages/otel-sink/"), engine("packages/otel-sink-ui/")],
    })),
  ],
  // The page and the package must use one copy of the API, so that they share the active span.
  resolve: { dedupe: ["@opentelemetry/api"] },
});
