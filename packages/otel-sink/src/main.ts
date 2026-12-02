#!/usr/bin/env node
/**
 * This file is the entry of the process, and the only file that uses `run()`. The lifecycle owns the
 * signals of the process. After SIGTERM or Ctrl-C, the service stops in its phases, and the process
 * exits with 0 or 1.
 *
 * The environment gives `PORT` (4318), `PROBE_PORT` (9090), `SERVICE_PROFILE` (`local`) and `SINK_DB`
 * (`otel-sink.db` in the home folder). The value in parentheses is the value without the variable. `SINK_RETENTION`
 * is the path of a JSON file with the retention rules, for example the event rules. Without it, the rules are the
 * default rules. `SINK_SLO` is the path of a JSON file with a list of SLOs, for `GET /api/slo`. Without it, the sink has no SLO.
 *
 * The run starts the context of otel-ts, so each log and each span of a request has its context. With a value in
 * `OTEL_EXPORTER_OTLP_ENDPOINT`, the run also exports the spans.
 *
 * The first dependency of the service writes the discovery file (`discoveryHandle`) with the process ID and the port.
 * `otel-sink service stop` reads it to stop this process. The shutdown removes the file before the process exits.
 *
 * The command `otel-sink service <action>` does not start the sink. It installs, starts, stops or removes the user
 * service of the sink (`./service.ts`), and the process exits with its code.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { nodeHostPorts } from "@mark1russell7/service/host";
import { createPrinter } from "@mark1russell7/text/print";
import { PROFILES, declare, isOwnEndpoint, retentionOf, sloOf } from "./index.ts";
import { SERVICE_USAGE, discoveryHandle, serviceCommand } from "./service.ts";

/** This function gives a port from the environment, or the fallback when the variable is not set. */
const port = (name: string, fallback: number): number => {
  const text = process.env[name];
  const value = text === undefined ? fallback : Number(text);
  if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error(`${name} is not a port: ${text}`);
  return value;
};

const [command, ...rest] = process.argv.slice(2);
const printer = createPrinter({ out: process.stdout, err: process.stderr });
if (command === "service") {
  process.exitCode = await serviceCommand(rest, nodeHostPorts(), { program: process.execPath, entry: fileURLToPath(import.meta.url) }, printer);
} else if (command !== undefined) {
  printer.status("fail", `The command "${command}" is not known. Without a command, otel-sink starts the sink.`);
  printer.line(`Usage: ${SERVICE_USAGE}`);
  process.exitCode = 2;
} else {
  await start();
}

/** This function starts the sink with the settings of the environment. */
async function start(): Promise<void> {
  const name = process.env["SERVICE_PROFILE"] ?? "local";
  const profile = PROFILES[name];
  if (profile === undefined) throw new Error(`SERVICE_PROFILE is "${name}". The profiles are: ${Object.keys(PROFILES).join(", ")}.`);

  const path = process.env["SINK_DB"] ?? join(homedir(), "otel-sink.db");

  const api = port("PORT", 4318);
  for (const name of ["OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT", "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT"])
    if (isOwnEndpoint(process.env[name], api)) throw new Error(`${name} is the receiver of this sink. The sink must not export its own telemetry to itself.`);

  const retention = process.env["SINK_RETENTION"];
  const rules = retention === undefined || retention === "" ? undefined : retentionOf(readFileSync(retention, "utf8"));
  const sloFile = process.env["SINK_SLO"];
  const slos = sloFile === undefined || sloFile === "" ? undefined : sloOf(readFileSync(sloFile, "utf8"));

  // A bug class: run() resolves when the startup ends. A removal of the file after run() removed it at once.
  await declare({ port: api, probePort: port("PROBE_PORT", 9090), profile, path, rules, slos, discovery: discoveryHandle(api, nodeHostPorts()) }).run();
}
