/**
 * The gate of the entry `/semconv`: each constant has the value of the constant of the same name in
 * `@opentelemetry/semantic-conventions` (the root for the stable names, `/incubating` for the names in development).
 * A change of a name upstream turns this test red, so the one copy of the names stays true.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import * as stable from "@opentelemetry/semantic-conventions";
import * as incubating from "@opentelemetry/semantic-conventions/incubating";
import * as names from "../../src/semconv.js";

const upstream: Record<string, unknown> = { ...incubating, ...stable };
/** The version of the installed conventions. The package exports no `./package.json`, so the test finds the file. */
function installedVersion(): string {
  let folder = dirname(createRequire(import.meta.url).resolve("@opentelemetry/semantic-conventions"));
  for (;;) {
    const file = join(folder, "package.json");
    if (existsSync(file)) {
      const manifest = JSON.parse(readFileSync(file, "utf8")) as { name?: string; version: string };
      if (manifest.name === "@opentelemetry/semantic-conventions") return manifest.version;
    }
    const up = dirname(folder);
    if (up === folder) throw new Error("no package.json of @opentelemetry/semantic-conventions");
    folder = up;
  }
}
const installed = installedVersion();

/** The parts of a version as numbers */
const parts = (version: string): number[] => version.split("-")[0]!.split(".").map(Number);

describe("the names of /semconv", () => {
  it("come from the installed version of the conventions, or an older one", () => {
    const [major, minor] = parts(names.SEMCONV_VERSION);
    const [installedMajor, installedMinor] = parts(installed);
    expect(installedMajor).toBe(major);
    expect(installedMinor).toBeGreaterThanOrEqual(minor!);
  });

  const constants = Object.entries(names).filter(([name]) => name !== "SEMCONV_VERSION");

  it("has the 44 constants of the HTTP, RPC, database, messaging and CloudEvents spans and of the page routes", () => {
    expect(constants).toHaveLength(44);
  });

  it.each(constants)("%s has the value of the conventions", (name, value) => {
    expect(upstream[name], `${name} is not in @opentelemetry/semantic-conventions ${installed}`).toBeDefined();
    expect(value).toBe(upstream[name]);
  });

  it("marks as stable only the names of the stable entry", () => {
    // A name that is not in the stable entry must say "Development." in its doc comment (checked by the list here)
    const development = constants.map(([name]) => name).filter((name) => !(name in stable));
    expect(development.sort()).toEqual(
      [
        "ATTR_CLOUDEVENTS_EVENT_ID",
        "ATTR_CLOUDEVENTS_EVENT_SOURCE",
        "ATTR_CLOUDEVENTS_EVENT_SPEC_VERSION",
        "ATTR_CLOUDEVENTS_EVENT_SUBJECT",
        "ATTR_CLOUDEVENTS_EVENT_TYPE",
        "ATTR_MESSAGING_BATCH_MESSAGE_COUNT",
        "ATTR_MESSAGING_DESTINATION_NAME",
        "ATTR_MESSAGING_MESSAGE_ID",
        "ATTR_MESSAGING_OPERATION_NAME",
        "ATTR_MESSAGING_OPERATION_TYPE",
        "ATTR_MESSAGING_SYSTEM",
        "ATTR_URL_TEMPLATE",
        "DB_SYSTEM_NAME_VALUE_SQLITE",
        "MESSAGING_OPERATION_TYPE_VALUE_CREATE",
        "MESSAGING_OPERATION_TYPE_VALUE_PROCESS",
        "MESSAGING_OPERATION_TYPE_VALUE_RECEIVE",
        "MESSAGING_OPERATION_TYPE_VALUE_SEND",
        "MESSAGING_OPERATION_TYPE_VALUE_SETTLE",
      ].sort(),
    );
  });
});
