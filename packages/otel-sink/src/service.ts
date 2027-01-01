/**
 * This file is the command `otel-sink service`. It makes the sink a user service of the system: a task of Task Scheduler
 * on Windows, or a unit of systemd on Linux. The service starts at logon, and the system starts it again 1 minute after it stops.
 *
 * The task has no environment of its own. Thus the settings of the sink (`PORT`, `PROBE_PORT`, `SINK_DB`) go in an env
 * file, and Node reads it with `--env-file` before the sink starts.
 *
 * The task starts the launcher of the folder of the service (`./launch.ts`), and the launcher starts the entry of the sink. Thus
 * the task has no path in the folder of one Node version. `status` tells when the Node program or each entry is missing.
 *
 * The sink writes a discovery file at its start (`sinkDiscoveryPath`). Stop and uninstall read it and stop the process
 * tree of the sink. On Windows, the end of the task does not stop the Node process, so without the file the old process keeps the port.
 */
import type { DependencyHandle } from "@mark1russell7/service";
import type { DiscoveryRead, HostPorts, ServiceOutcome, ServiceSpec } from "@mark1russell7/service/host";
import {
  discoveryOf,
  installService,
  joinPath,
  parseEnvFile,
  removeDiscovery,
  serviceStatus,
  startService,
  stopService,
  uninstallService,
  writeDiscovery,
} from "@mark1russell7/service/host";
import type { Printer } from "@mark1russell7/text/print";
import { LAUNCHER_FILE, launchRecordOf, launchState, removeLauncher, writeLauncher, type LaunchState } from "./launch.ts";
import { lookUntil } from "./look-until.ts";

/** This name is the name of the task and of the unit. */
export const SERVICE_NAME = "otel-sink";

/** This text tells the forms of the command. */
export const SERVICE_USAGE = "otel-sink service install [--env-file <absolute path>] | uninstall | start | stop | restart [--env-file <absolute path>] | status";

/** These are the parts of the command line of the service. */
export interface SinkProgram {
  /** This path is the path of Node, for example `process.execPath`. */
  readonly program: string;
  /** This path is the path of the entry of the sink: `main.js` of the package, or the launcher that starts it. */
  readonly entry: string;
  /** This text is the version of the installed package. Restart waits for a sink with this version. */
  readonly version?: string | undefined;
}

/** This port is the port of the API of a sink with no `PORT` in its env file. */
export const DEFAULT_SINK_PORT = 4318;

/**
 * This function gives the port of the API from an env file: its `PORT`, or `DEFAULT_SINK_PORT`. A file that does not
 * exist, or a `PORT` that is not a port, gives the default port.
 * @param envFile - The absolute path of the env file, or undefined.
 * @param ports - The host: its files.
 * @returns The port.
 */
export const sinkPortOf = async (envFile: string | undefined, ports: HostPorts): Promise<number> => {
  if (envFile === undefined) return DEFAULT_SINK_PORT;
  const text = await ports.files.read(envFile);
  const value = text === null ? undefined : parseEnvFile(text).env["PORT"];
  const port = value === undefined ? Number.NaN : Number(value);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : DEFAULT_SINK_PORT;
};

/** The most time that restart waits for a new sink, in milliseconds. The task starts its program within seconds. */
export const RESTART_LIMIT_MS = 90_000;

/** The time between two reads of `GET /api/health` during a restart, in milliseconds. */
export const RESTART_POLL_MS = 1000;

/** The identity that `GET /api/health` gives. */
export interface SinkIdentity {
  readonly pid: number;
  readonly version: string | null;
}

/** This function gives the address of `GET /api/health` of the sink on a port of this computer. */
export const healthUrl = (port: number): string => `http://127.0.0.1:${port}/api/health`;

/** This function reads `GET /api/health` of the sink on a port. It gives null when no sink answers with an identity. */
export const healthOf = async (port: number, ports: Pick<HostPorts, "net">, timeoutMs = 2000): Promise<SinkIdentity | null> => {
  const answer = await ports.net.httpText?.(healthUrl(port), timeoutMs, 4096).catch(() => null);
  if (answer === null || answer === undefined || answer.status !== 200) return null;
  try {
    const body = JSON.parse(answer.body) as { pid?: unknown; version?: unknown };
    return typeof body.pid === "number" ? { pid: body.pid, version: typeof body.version === "string" ? body.version : null } : null;
  } catch {
    return null;
  }
};

/**
 * This function restarts the service, and proves the result. It reads the identity of the sink, stops the service (the
 * supervisor and the sink), starts it, and reads `GET /api/health` each second. It ends when a sink with a new process
 * ID and the installed version answers. Its last line gives the old ID, the new ID and the version. Else it gives 1.
 */
const restart = async (spec: ServiceSpec, instance: { readonly discovery: string }, port: number, program: SinkProgram, ports: HostPorts, printer: Printer): Promise<number> => {
  const before = await healthOf(port, ports);
  const stopped = await stopService(spec, ports, instance);
  if (stopped.kind !== "done") return report("restart (stop)", stopped, printer);
  const started = await startService(spec, ports);
  if (started.kind !== "done") return report("restart (start)", started, printer);
  let last = null as SinkIdentity | null;
  const since = ports.clock.now();
  const fresh = await lookUntil<SinkIdentity | "late">(
    async () => {
      last = await healthOf(port, ports);
      if (last !== null && last.pid !== before?.pid && (program.version === undefined || last.version === program.version)) return last;
      return ports.clock.now() - since >= RESTART_LIMIT_MS ? "late" : undefined;
    },
    { name: "otel-sink.restart", everyMs: RESTART_POLL_MS, clock: ports.clock },
  );
  if (fresh !== "late") {
    printer.status("ok", `${SERVICE_NAME} restart: old pid ${before?.pid ?? "none"}, new pid ${fresh.pid}, version ${fresh.version ?? "unknown"}`);
    return 0;
  }
  const seen = last === null ? `no sink answers on port ${port}` : `the sink answers with pid ${last.pid} and version ${last.version ?? "unknown"}`;
  printer.status("fail", `${SERVICE_NAME} restart: after ${RESTART_LIMIT_MS / 1000} s, ${seen}. Expected a pid other than ${before?.pid ?? "none"} and version ${program.version ?? "any"}.`);
  return 1;
};

/** These options go with the spec of the service. */
export interface SinkServiceOptions extends SinkProgram {
  /** This path is the env file that Node reads before the sink starts. Without it, the sink has its default settings. */
  readonly envFile?: string | undefined;
}

/** This function tells if a path is absolute on the platform. */
const absolute = (platform: string, path: string): boolean =>
  platform === "win32" ? /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\") : path.startsWith("/");

/**
 * This function gives the spec of the service of the sink. The files of the host go in the folder `.otel-sink` of the home folder.
 * @param options - The program, the entry and the env file.
 * @param ports - The host. Its platform and its home folder give the folder of the files.
 * @returns The spec of the service.
 */
/** This function gives the folder of the files of the service: `.otel-sink` in the home folder. */
export const sinkStateDir = (ports: Pick<HostPorts, "platform" | "homeDir">): string => joinPath(ports.platform, ports.homeDir, ".otel-sink");

export const sinkServiceSpec = (options: SinkServiceOptions, ports: HostPorts): ServiceSpec => ({
  name: SERVICE_NAME,
  description: "otel-sink: an OTLP/HTTP receiver with a SQLite store and queries over HTTP",
  program: options.program,
  args: options.envFile === undefined ? [options.entry, "supervise"] : [options.entry, "supervise", `--env-file=${options.envFile}`],
  start: "logon",
  restart: { after: { value: 1, unit: "min" } },
  stateDir: sinkStateDir(ports),
});

/**
 * This function gives the path of the discovery file of the sink, in the folder of the files of the service.
 * @param ports - The host. Its platform and its home folder give the folder.
 * @returns The path, for example `C:\Users\me\.otel-sink\otel-sink.json`.
 */
export const sinkDiscoveryPath = (ports: Pick<HostPorts, "platform" | "homeDir">): string =>
  joinPath(ports.platform, sinkStateDir(ports), `${SERVICE_NAME}.json`);

/**
 * This function gives the dependency of the discovery file. Give it to `declare` as `discovery`. Its connect writes the
 * record of this process, and its close removes the record. The lifecycle closes it in the phase "tear down dependencies".
 *
 * Code after `run()` cannot remove the file. `run()` resolves when the startup ends, and the lifecycle ends the
 * process when the shutdown ends.
 * @param port - The port of the API. The port 0 gives a port of the system, unknown here, so the record gets no port.
 * @param ports - The host: the path, the process ID and the start time of this process.
 * @returns The handle of the dependency.
 */
export const discoveryHandle = (port: number, ports: HostPorts): DependencyHandle => {
  const path = sinkDiscoveryPath(ports);
  const fixed = port === 0 ? null : port;
  return {
    connect: () => writeDiscovery(path, discoveryOf({ port: fixed, url: fixed === null ? null : `http://127.0.0.1:${fixed}/` }, ports), ports),
    // removeDiscovery removes only the record of this process: a new sink can have written its own record.
    close: async () => {
      await removeDiscovery(path, ports);
    },
  };
};

/** This function gives the words of a read of the discovery file, for the status table. */
const instanceWords = (instance: DiscoveryRead | null): string => {
  if (instance === null || instance.kind === "absent") return "none";
  if (instance.kind === "running") return `process ${instance.record.pid}${instance.record.port === null ? "" : `, port ${instance.record.port}`}`;
  if (instance.kind === "stale") return `none (${instance.why})`;
  return `unknown (${instance.problem})`;
};

/** This function gives the words of the state of the launcher, for the status table. */
const launchWords = (state: LaunchState): string => {
  if (state.kind === "unknown") return "unknown (an older version installed the service)";
  if (state.kind === "missing") return `missing: ${state.paths.join(", ")}`;
  return state.missing.length === 0 ? state.entry : `${state.entry} (missing: ${state.missing.join(", ")})`;
};

/**
 * This function writes the status of the service. It gives 1 when the service is installed and cannot start, because the
 * Node program or each entry of the sink is missing. Else it gives 0.
 */
const status = async (spec: ServiceSpec, instance: { readonly discovery: string }, ports: HostPorts, printer: Printer): Promise<number> => {
  const read = await serviceStatus(spec, ports, instance);
  const launch = read.installed ? await launchState(sinkStateDir(ports), ports) : undefined;
  printer.table(
    [
      ["installed", read.installed ? "yes" : "no"],
      ["state", read.state],
      ["instance", instanceWords(read.instance)],
      ...(launch === undefined ? [] : [["entry", launchWords(launch)]]),
    ],
    { head: [SERVICE_NAME, ""] },
  );
  if (launch?.kind !== "missing") return 0;
  printer.status("fail", `${SERVICE_NAME} status: the service cannot start, because these files are missing: ${launch.paths.join(", ")}. Run "otel-sink service install" again.`);
  return 1;
};

/**
 * This function writes the launcher, then installs the service that starts it. A platform with no user services gets no
 * launcher. A write that fails gives 1.
 */
const install = async (spec: ServiceSpec, program: SinkProgram, ports: HostPorts, printer: Printer): Promise<number> => {
  if (ports.platform === "win32" || ports.platform === "linux") {
    try {
      await writeLauncher(sinkStateDir(ports), launchRecordOf(ports.platform, program.program, program.entry), ports);
    } catch (error) {
      printer.error(error, `${SERVICE_NAME} install: the launcher was not written`);
      return 1;
    }
  }
  return report("install", await installService(spec, ports), printer);
};

/** This function removes the service, then its launcher. The launcher stays when the service stays. */
const uninstall = async (spec: ServiceSpec, instance: { readonly discovery: string }, ports: HostPorts, printer: Printer): Promise<number> => {
  const outcome = await uninstallService(spec, ports, instance);
  if (outcome.kind === "done")
    try {
      await removeLauncher(sinkStateDir(ports), ports);
    } catch (error) {
      printer.error(error, `${SERVICE_NAME} uninstall: the launcher stays`);
    }
  return report("uninstall", outcome, printer);
};

/** A parse is the action of the command and its env file, or the problem of the command line. */
type Parse = { readonly action: string; readonly envFile: string | undefined } | { readonly problem: string };

const ACTIONS = new Set(["install", "uninstall", "start", "stop", "restart", "status"]);

/** This function tells if an action takes the option `--env-file`. Restart reads the port of the sink from the file. */
const takesEnvFile = (action: string): boolean => action === "install" || action === "restart";

/** This function reads the words after `service`. */
const parse = (args: readonly string[]): Parse => {
  const [action, ...rest] = args;
  if (action === undefined || !ACTIONS.has(action)) return { problem: `The action "${action ?? ""}" is not known.` };
  let envFile: string | undefined;
  for (let index = 0; index < rest.length; index += 1) {
    const word = rest[index] ?? "";
    if (takesEnvFile(action) && word === "--env-file" && rest[index + 1] !== undefined) {
      envFile = rest[index + 1];
      index += 1;
    } else if (takesEnvFile(action) && word.startsWith("--env-file=")) envFile = word.slice("--env-file=".length);
    else return { problem: `The word "${word}" is not an option of the action ${action}.` };
  }
  return { action, envFile };
};

/** This function writes an outcome, and gives the exit code: 0 for done, else 1. */
const report = (action: string, outcome: ServiceOutcome, printer: Printer): number => {
  switch (outcome.kind) {
    case "done":
      printer.status("ok", `${SERVICE_NAME} ${action}: done`);
      for (const file of outcome.files) printer.line(`  file: ${file}`);
      return 0;
    case "failed":
      printer.status("fail", `${SERVICE_NAME} ${action}: ${outcome.problem}`);
      return 1;
    case "refused":
      for (const problem of outcome.problems) printer.status("fail", `${SERVICE_NAME} ${action}: ${problem}`);
      return 1;
    case "unsupported":
      printer.status("fail", `${SERVICE_NAME} ${action}: the platform ${outcome.platform} has no user services. Use Windows or Linux.`);
      return 1;
  }
};

/**
 * This function does the command `otel-sink service`. It does not throw.
 * @param args - The words after `service`, for example `["install", "--env-file", "C:\\sink.env"]`.
 * @param ports - The host: `nodeHostPorts()` in the program, `fakeHost().ports` in a test.
 * @param program - The path of Node and the path of the entry of the sink.
 * @param printer - The printer of the output.
 * @returns The exit code: 0 when the action is done, 1 when it failed, 2 when the command line is bad.
 */
export const serviceCommand = async (args: readonly string[], ports: HostPorts, program: SinkProgram, printer: Printer): Promise<number> => {
  const parsed = parse(args);
  if ("problem" in parsed) {
    printer.status("fail", parsed.problem);
    printer.line(`Usage: ${SERVICE_USAGE}`);
    return 2;
  }
  const { action, envFile } = parsed;
  if (envFile !== undefined) {
    if (!absolute(ports.platform, envFile)) {
      printer.status("fail", `The env file "${envFile}" is not an absolute path. The task starts in another folder, so give the full path.`);
      return 2;
    }
    if ((await ports.files.read(envFile)) === null) {
      printer.status("fail", `The env file "${envFile}" does not exist. Write it first, for example with the line PORT=4318.`);
      return 2;
    }
  }
  // The task names the launcher, not the entry: the path of the entry can be in the folder of one Node version.
  const spec = sinkServiceSpec({ ...program, entry: joinPath(ports.platform, sinkStateDir(ports), LAUNCHER_FILE), envFile }, ports);
  // Stop, uninstall and status read the discovery file. Thus stop ends the process of the sink, not only the task.
  const instance = { discovery: sinkDiscoveryPath(ports) };
  if (action === "status") return status(spec, instance, ports, printer);
  if (action === "install") return install(spec, program, ports, printer);
  if (action === "uninstall") return uninstall(spec, instance, ports, printer);
  if (action === "restart") return restart(spec, instance, await sinkPortOf(envFile, ports), program, ports, printer);
  return report(action, action === "start" ? await startService(spec, ports) : await stopService(spec, ports, instance), printer);
};
