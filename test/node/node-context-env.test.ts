import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadOtelEnv, spanProcessorsFromEnv } from "../../src/node-context.js";

// The settings file of the export of a service (loadOtelEnv), and the processors that load the exporters only with an
// endpoint (spanProcessorsFromEnv). No test sends a span: the processors are made, then stopped.

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function settingsFile(text: string): string {
  const folder = mkdtempSync(join(tmpdir(), "otel-env-"));
  folders.push(folder);
  const file = join(folder, "otel.env");
  writeFileSync(file, text);
  return file;
}

describe("loadOtelEnv", () => {
  it("sets nothing when the file is missing", () => {
    const env: NodeJS.ProcessEnv = {};
    expect(loadOtelEnv(join(tmpdir(), "otel-ts-no-such-folder", "otel.env"), env)).toEqual({ set: [], kept: [], ignored: [] });
    expect(env).toEqual({});
  });

  it("sets only the OTEL_ variables that the environment does not have", () => {
    const file = settingsFile(
      [
        "# The sink of this computer",
        "OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4328",
        "OTEL_EXPORTER_OTLP_PROTOCOL=http/json",
        "OTEL_SERVICE_NAME=from-the-file",
        "PORT=9999",
        "",
      ].join("\n"),
    );
    const env: NodeJS.ProcessEnv = { OTEL_SERVICE_NAME: "from-the-environment" };
    expect(loadOtelEnv(file, env)).toEqual({
      set: ["OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_OTLP_PROTOCOL"],
      kept: ["OTEL_SERVICE_NAME"],
      ignored: ["PORT"],
    });
    expect(env).toEqual({
      OTEL_SERVICE_NAME: "from-the-environment",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4328",
      OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
    });
  });

  it("gives the error of a file that it cannot read for another reason", () => {
    const folder = mkdtempSync(join(tmpdir(), "otel-env-"));
    folders.push(folder);
    // A folder in place of the file: the read fails with EISDIR, not ENOENT.
    expect(() => loadOtelEnv(folder, {})).toThrow();
  });
});

describe("spanProcessorsFromEnv", () => {
  it("gives no processor with no endpoint", async () => {
    expect(await spanProcessorsFromEnv({})).toEqual([]);
    expect(await spanProcessorsFromEnv({ OTEL_EXPORTER_OTLP_ENDPOINT: "" })).toEqual([]);
  });

  it("gives the processors of the export with an endpoint, and none with OTEL_TRACES_EXPORTER=none", async () => {
    const env = { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9", OTEL_EXPORTER_OTLP_PROTOCOL: "http/json" };
    const processors = await spanProcessorsFromEnv(env);
    expect(processors.length).toBeGreaterThan(0);
    await Promise.all(processors.map((processor) => processor.shutdown()));

    expect(await spanProcessorsFromEnv({ ...env, OTEL_TRACES_EXPORTER: "none" })).toEqual([]);
  });
});
