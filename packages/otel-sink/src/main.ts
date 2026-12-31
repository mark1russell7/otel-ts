#!/usr/bin/env node
/**
 * This file is the entry of the process, and the only file that uses `run()`. The lifecycle owns the
 * signals of the process. After SIGTERM or Ctrl-C, the service stops in its phases, and the process
 * exits with 0 or 1. Each error of the service, for example a port that another server holds, gives one line on the
 * standard error and one log record (`./service-errors.ts`).
 *
 * The environment gives `PORT` (4318), `PROBE_PORT` (9090), `SERVICE_PROFILE` (`local`) and `SINK_DB`
 * (`otel-sink.db` in the home folder). The value in parentheses is the value without the variable. `SINK_RETENTION`
 * is the path of a JSON file with the retention rules, for example the event rules and the metric rules. Without it, the rules are the
 * default rules. `SINK_LIMIT_BYTES` is the upper limit of the sum of the sizes of the rules, in bytes. Without it, the limit is 1 GiB. `SINK_SLO` is the path of a JSON file with a list of SLOs, for `GET /api/slo`. Without it, the sink has no SLO.
 * `SINK_ALERTS` is the path of a JSON file with the alert rules, the contact points, the policy tree and the silences
 * (`AlertingConfig`). Without it, the sink has no alert rule and no alerting worker. `SINK_COVERAGE` is the path of a JSON
 * file with the floors of the coverage of the context keys (`CoverageGateConfig`), the budgets of the series and the limits of the telemetry. Without it, the sink checks no floor.
 * `SINK_NOTES` is the path of a JSON file with the writers of the notes (`NoteWritersConfig`): each id with the SHA-256 of its token.
 * Without it, the sink refuses each write of a note. `SINK_SILENCES` is the path of a JSON file of the same format with the writers of the
 * silences (`SilenceWritersConfig`). Without it, the sink refuses each write of a silence. `SINK_ALERT_DELIVERY` names a module whose
 * default export delivers each notice of an alert (`alertDeliveryOf`). Without it, the sink only records the notices.
 *
 * `SINK_RESOURCE_LABELS` is a list of resource attributes with a comma between two (`resourceLabelsOf`), for example
 * `host.name`. Each one is a label of each PromQL series. Without it, two computers with the same service have one series.
 *
 * The run starts the context of otel-ts, so each log and each span of a request has its context. With a value in
 * `OTEL_EXPORTER_OTLP_ENDPOINT`, the run also exports the spans.
 *
 * The first dependency of the service writes the discovery file (`discoveryHandle`) with the process ID and the port.
 * `otel-sink service stop` reads it to stop this process. The shutdown removes the file before the process exits.
 *
 * The command `otel-sink supervise [--env-file=<path>]` starts the supervisor of the sink (`./supervise.ts`): the user service
 * runs it. The supervisor starts the sink as its child, with the variable `OTEL_SINK_SUPERVISED`. A supervised sink writes no
 * discovery file (the supervisor writes it), and it stops when its IPC channel closes or gives the message "shutdown".
 *
 * The command `otel-sink check [<rules file>] [--env-file=<path>]` checks the retention rules and does not start the sink
 * (`./check.ts`).
 *
 * The command `otel-sink service <action>` does not start the sink. It installs, starts, stops or removes the user
 * service of the sink (`./service.ts`), and the process exits with its code. The service starts this entry through the
 * launcher of the folder of the service (`./launch.ts`).
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Profile } from "@mark1russell7/service";
import { nodeHostPorts } from "@mark1russell7/service/host";
import { createPrinter } from "@mark1russell7/text/print";
import { PROFILES, alertDeliveryOf, alertingOf, coverageGateOf, declare, isOwnEndpoint, limitBytesOf, noteWritersOf, resourceLabelsOf, retentionOf, silenceWritersOf, sloOf, tokenNoteWriter, tokenSilenceWriter } from "./index.ts";
import { CHECK_USAGE, checkCommand } from "./check.ts";
import { childEntryOf } from "./launch.ts";
import { serviceErrors } from "./service-errors.ts";
import { SERVICE_USAGE, discoveryHandle, serviceCommand, sinkPortOf } from "./service.ts";
import { SUPERVISED_ENV, declareSupervisor } from "./supervise.ts";

/** The version of the package, from its package.json. The file is next to the folder of this entry, in src and in dist. */
const version = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: unknown }).version;
const VERSION = typeof version === "string" ? version : undefined;
const ENTRY = fileURLToPath(import.meta.url);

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
  process.exitCode = await serviceCommand(rest, nodeHostPorts(), { program: process.execPath, entry: ENTRY, version: VERSION }, printer);
} else if (command === "supervise") {
  await supervise(rest);
} else if (command === "check") {
  process.exitCode = await checkCommand(rest, nodeHostPorts(), printer);
} else if (command !== undefined) {
  printer.status("fail", `The command "${command}" is not known. Without a command, otel-sink starts the sink.`);
  printer.line(`Usage: ${SERVICE_USAGE}`);
  printer.line(`       ${CHECK_USAGE}`);
  process.exitCode = 2;
} else {
  await start();
}

/** This function starts the sink with the settings of the environment. */
async function start(): Promise<void> {
  const profile = profileOf();

  const path = process.env["SINK_DB"] ?? join(homedir(), "otel-sink.db");

  const api = port("PORT", 4318);
  for (const name of ["OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT", "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT"])
    if (isOwnEndpoint(process.env[name], api)) throw new Error(`${name} is the receiver of this sink. The sink must not export its own telemetry to itself.`);

  const retention = process.env["SINK_RETENTION"];
  const rules = retention === undefined || retention === "" ? undefined : retentionOf(readFileSync(retention, "utf8"));
  const sloFile = process.env["SINK_SLO"];
  const slos = sloFile === undefined || sloFile === "" ? undefined : sloOf(readFileSync(sloFile, "utf8"));
  const alertsFile = process.env["SINK_ALERTS"];
  const alerting = alertsFile === undefined || alertsFile === "" ? undefined : alertingOf(readFileSync(alertsFile, "utf8"));
  const coverageFile = process.env["SINK_COVERAGE"];
  const coverage = coverageFile === undefined || coverageFile === "" ? undefined : coverageGateOf(readFileSync(coverageFile, "utf8"));
  const notesFile = process.env["SINK_NOTES"];
  const noteWriter = notesFile === undefined || notesFile === "" ? undefined : tokenNoteWriter(noteWritersOf(readFileSync(notesFile, "utf8")));

  const silencesFile = process.env["SINK_SILENCES"];
  const silenceWriter = silencesFile === undefined || silencesFile === "" ? undefined : tokenSilenceWriter(silenceWritersOf(readFileSync(silencesFile, "utf8")));
  const delivery = process.env["SINK_ALERT_DELIVERY"];
  if (delivery !== undefined && delivery !== "" && alerting === undefined) throw new Error("SINK_ALERT_DELIVERY needs the alert rules of SINK_ALERTS.");
  const onNotification = delivery === undefined || delivery === "" ? undefined : alertDeliveryOf(delivery);

  // A bug class: run() resolves when the startup ends. A removal of the file after run() removed it at once.
  // A supervised sink: the supervisor writes the discovery file, and the IPC channel stops the sink.
  const supervised = process.env[SUPERVISED_ENV] === "1";
  const identity = { version: VERSION ?? null, pid: process.pid, startedAt: new Date().toISOString() };
  const discovery = supervised ? undefined : discoveryHandle(api, nodeHostPorts());
  const svc = declare({ port: api, probePort: port("PROBE_PORT", 9090), profile, path, rules, limitBytes: limitBytesOf(process.env["SINK_LIMIT_BYTES"]), resourceLabels: resourceLabelsOf(process.env["SINK_RESOURCE_LABELS"]), slos, alerting, onNotification, coverage, noteWriter, silenceWriter, identity, discovery });
  await (supervised ? svc.trigger("ipc-close").trigger("ipc-message", { match: "shutdown", as: "SIGTERM" }) : svc).run({ record: serviceErrors(printer) });
}

/** This function starts the supervisor of the sink. The words are the options after `supervise`. */
async function supervise(words: readonly string[]): Promise<void> {
  const option = words.find((word) => word.startsWith("--env-file="));
  const unknown = words.filter((word) => word !== option);
  if (unknown.length > 0) {
    printer.status("fail", `The words "${unknown.join(" ")}" are not options of supervise. Usage: otel-sink supervise [--env-file=<absolute path>]`);
    process.exitCode = 2;
    return;
  }
  const envFile = option?.slice("--env-file=".length);
  const ports = nodeHostPorts();
  await declareSupervisor({ program: process.execPath, entry: childEntryOf(process.argv[1], ENTRY), envFile, port: await sinkPortOf(envFile, ports), profile: profileOf() }, ports).run({ record: serviceErrors(printer) });
}

/** This function gives the profile of the shutdown that `SERVICE_PROFILE` names, `local` by default. */
function profileOf(): Profile {
  const name = process.env["SERVICE_PROFILE"] ?? "local";
  const profile = PROFILES[name];
  if (profile === undefined) throw new Error(`SERVICE_PROFILE is "${name}". The profiles are: ${Object.keys(PROFILES).join(", ")}.`);
  return profile;
}
