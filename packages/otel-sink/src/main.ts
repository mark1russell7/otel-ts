#!/usr/bin/env node
/**
 * This file is the entry of the process, and the only file that uses `run()`. The lifecycle owns the
 * signals of the process. After SIGTERM or Ctrl-C, the service stops in its phases, and the process
 * exits with 0 or 1.
 *
 * The environment gives `PORT` (4318), `PROBE_PORT` (9090), `SERVICE_PROFILE` (`local`) and `SINK_DB`
 * (`otel-sink.db` in the home folder). The value in parentheses is the value without the variable. `SINK_RETENTION`
 * is the path of a JSON file with the retention rules, for example the event rules. Without it, the rules are the
 * default rules.
 *
 * The run starts the context of otel-ts, so each log and each span of a request has its context. With a value in
 * `OTEL_EXPORTER_OTLP_ENDPOINT`, the run also exports the spans.
 *
 * Before the sink starts, the run writes the discovery file of the service (`sinkDiscoveryPath`) with its process ID
 * and its port. `otel-sink service stop` reads it to stop this process. After a stop in phases, the run removes the file.
 *
 * The command `otel-sink service <action>` does not start the sink. It installs, starts, stops or removes the user
 * service of the sink (`./service.ts`), and the process exits with its code.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { discoveryOf, nodeHostPorts, removeDiscovery, writeDiscovery } from "@mark1russell7/service/host";
import { createPrinter } from "@mark1russell7/text/print";
import { PROFILES, declare, isOwnEndpoint, retentionOf } from "./index.ts";
import { SERVICE_USAGE, serviceCommand, sinkDiscoveryPath } from "./service.ts";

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

  const host = nodeHostPorts();
  const discovery = sinkDiscoveryPath(host);
  // PORT=0 gives a port of the system, unknown here. A discovery record with the port 0 is malformed, so it gets no port.
  const fixed = api === 0 ? null : api;
  await writeDiscovery(discovery, discoveryOf({ port: fixed, url: fixed === null ? null : `http://127.0.0.1:${fixed}/` }, host), host);
  try {
    await declare({ port: api, probePort: port("PROBE_PORT", 9090), profile, path, rules }).run();
  } finally {
    // removeDiscovery removes only the record of this process: a new sink can have written its own record.
    await removeDiscovery(discovery, host);
  }
}
