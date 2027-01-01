/**
 * This file is the command `otel-sink supervise`: the process that the user service starts. It supervises one child, the
 * sink, with the group supervisor of `@mark1russell7/service/host`. It is not the sink: it opens no store and no port.
 *
 * Why a supervisor: on Windows, the task starts a hidden console host, and the host starts Node. When the task ends,
 * Windows stops only the host. A sink with no supervisor then stays alive and keeps its port. The supervisor declares the
 * trigger `parent-exit`, so it stops when its host stops, and its staged stop stops the sink.
 *
 * - The child gets an IPC channel. The staged stop sends the message "shutdown", and the sink stops in its phases.
 *   The sink also stops when the channel closes. Thus a stop of the tree of the supervisor also stops the sink.
 * - The log of the sink goes to `~/.otel-sink/logs/sink.log` (10 MB, 3 old files), with the notes of the supervisor.
 * - The supervisor says that the sink is ready when `GET /api/health` gives the process ID of its child. Thus the child
 *   listens, and the answer does not come from another sink on the same port.
 * - The supervisor restarts the sink after an exit, with a backoff of 1 s that doubles to 1 min.
 * - After `FAILED_STARTS` failed starts in sequence, the supervisor ends with an error and the exit code 1. On
 *   Linux, systemd then shows the result `exit-code`, and it starts the supervisor again after 1 minute. A failed start is
 *   a start whose child ended before it was ready.
 *
 * A bug class: the store refused its retention rules, and the sink stopped at each start. The group had no ready probe, so
 * the supervisor wrote "ready" 1 ms after each start, 1,629 times in sequence. The user service stayed active.
 *
 * - The lock of the program lets one supervisor start the sink. A second supervisor waits for the lock. A lock of a
 *   process that is not alive is stale, and the next supervisor removes it.
 * - The discovery file `otel-sink.json` names the supervisor, so `otel-sink service stop` stops the tree: the supervisor
 *   and the sink. The group writes `sink.json` for the child.
 */
import { service } from "@mark1russell7/service";
import type { Lifecycle, Profile, ServiceBuilder, TransportImpl } from "@mark1russell7/service";
import type { ChildHandle, GroupSpec, HostPorts, ReadySpec } from "@mark1russell7/service/host";
import { superviseGroup, supervisorNote } from "@mark1russell7/service/host";
import { metrics } from "@opentelemetry/api";
import { DEFAULT_SINK_PORT, SERVICE_NAME, discoveryHandle, healthOf, healthUrl, sinkStateDir, type SinkServiceOptions } from "./service.ts";

/** This name is the name of the program of the sink in the group. Its log is `logs/sink.log`, and its discovery file `sink.json`. */
export const SINK_PROGRAM = "sink";

/** This variable tells the sink that a supervisor started it. Then the sink writes no discovery file, and it obeys its IPC channel. */
export const SUPERVISED_ENV = "OTEL_SINK_SUPERVISED";

/** The count of failed starts in sequence that ends the supervisor. With the backoff, the last start comes at most 15 s after the first exit. */
export const FAILED_STARTS = 5;

/** These are the options of the supervisor: the program of the sink, the port of its API, and the profile of the shutdown. */
export interface SupervisorOptions extends SinkServiceOptions {
  /** This number is the port of the API of the sink. The discovery file names it. */
  readonly port: number;
  /** This profile gives the phases of the shutdown and the effect of a second signal, as for the sink. */
  readonly profile: Profile;
  /** This count of failed starts in sequence ends the supervisor: a whole number of 1 or more. The default is `FAILED_STARTS`. */
  readonly failedStarts?: number | undefined;
}

const s = (value: number) => ({ value, unit: "s" as const });

/**
 * This function gives the ready probe of the sink. The window is long, because the first start of a new version can change
 * each row of a large store. A stop in that time starts the change again. A sink that ends does not wait for the window.
 */
const readyOf = (port: number): ReadySpec => ({ probe: { kind: "http", url: healthUrl(port) }, interval: { value: 250, unit: "ms" }, timeout: s(2), within: s(300), grow: { factor: 2, cap: s(3600) } });

/**
 * This function gives the group of the supervisor: one program, the sink. The env file goes to the sink at each start,
 * so a change of the file takes effect at the next start of the sink.
 * @param options - The path of Node, the entry of the sink, the env file and the port of the API.
 * @param ports - The host: its platform and its home folder.
 * @returns The spec of the group.
 */
export const sinkGroupSpec = (options: SinkServiceOptions & Pick<SupervisorOptions, "port">, ports: Pick<HostPorts, "platform" | "homeDir">): GroupSpec => ({
  name: SERVICE_NAME,
  stateDir: sinkStateDir(ports),
  programs: [
    {
      name: SINK_PROGRAM,
      program: options.program,
      args: [options.entry],
      env: { [SUPERVISED_ENV]: "1" },
      ...(options.envFile === undefined ? {} : { envFile: options.envFile }),
      ipc: true,
      ready: readyOf(options.port),
    },
  ],
});

/** The metric of the starts of the sink, by their outcome: `ready` or `failed`. The runner of the supervisor exports it. */
export const START_METRIC = "otel_sink.supervisor.starts";

/** This function counts a start. The meter comes at each count, because the runner sets the provider after the declaration. */
const countStart = (outcome: "ready" | "failed"): void =>
  metrics
    .getMeter("@mark1russell7/otel-sink")
    .createCounter(START_METRIC, { description: "The starts of the sink by its supervisor, by their outcome", unit: "{start}" })
    .add(1, { "otel_sink.start.outcome": outcome });

/** The starts of the sink, as the supervisor counts them */
interface StartWatch {
  /** These ports go to the group. They count the starts, and their probe asks the child for its identity. */
  readonly ports: HostPorts;
  /** This method ends the count, before a stop of the group. An exit after it is not a failed start. */
  stop(): void;
}

/**
 * This function counts the failed starts in sequence. The group reads the answer of its probe through these ports. The
 * probe passes only when the answer has the process ID of the last child: another sink on the port does not make this
 * sink ready. The port comes from the environment of the child, because the env file can change between two starts.
 * @param ports - The host.
 * @param limit - The count of failed starts that gives up.
 * @param giveUp - This function gets the cause, one time.
 */
const watchStarts = (ports: HostPorts, limit: number, giveUp: (cause: string) => void): StartWatch => {
  let current: { readonly child: ChildHandle; readonly port: number; ready: boolean } | undefined;
  let failed = 0;
  let counts = true;
  let write: ((stream: "stdout" | "stderr", chunk: string | Uint8Array) => void) | undefined;
  const end = (cause: string): void => {
    counts = false;
    // The log of the sink also gets the cause: on Windows, no person sees the standard error of the supervisor.
    write?.("stderr", supervisorNote(ports.wall(), "error", `${cause}. The supervisor stops.`));
    giveUp(cause);
  };
  const spawn: HostPorts["processes"]["spawn"] = (request) => {
    const child = ports.processes.spawn(request);
    const start = { child, port: Number(request.env["PORT"] ?? DEFAULT_SINK_PORT), ready: false };
    current = start;
    child.onExit((code, signal) => {
      if (!counts || start.ready) return;
      failed += 1;
      countStart("failed");
      if (failed < limit) return;
      end(`the sink was not ready in ${failed} starts in sequence, and the last start ended with ${code === null ? `the signal ${signal ?? "unknown"}` : `the code ${code}`}`);
    });
    return {
      pid: child.pid,
      ipc: child.ipc,
      onOutput: (handler) => {
        write = handler;
        child.onOutput(handler);
      },
      onExit: (handler) => child.onExit(handler),
      send: (message) => child.send(message),
    };
  };
  const httpStatus: HostPorts["net"]["httpStatus"] = async (_url, timeoutMs) => {
    const start = current;
    if (start === undefined) return null;
    if (start.port === 0) {
      const cause = "the sink has PORT=0, and its supervisor needs a fixed port to find it";
      if (counts) end(cause);
      throw new Error(cause);
    }
    const identity = await healthOf(start.port, ports, timeoutMs);
    if (identity === null) return null;
    // The probe of the group takes the text of a throw as its problem.
    if (identity.pid !== start.child.pid) throw new Error(`the process ${identity.pid} answers on the port ${start.port}, not the sink ${start.child.pid ?? "none"}`);
    if (!start.ready) countStart("ready");
    start.ready = true;
    failed = 0;
    return 200;
  };
  return {
    ports: { ...ports, processes: { ...ports.processes, spawn }, net: { ...ports.net, httpStatus } },
    stop: () => {
      counts = false;
    },
  };
};

/**
 * This function declares the service of the supervisor. It starts nothing: the entry uses `run()`.
 * Its first dependency writes the discovery file with the process ID of the supervisor and the port of the sink.
 * Its second dependency is the group: its connect starts the sink, and its close stops the sink.
 * Its worker holds no work. It gets the lifecycle, so the last failed start can ask for the shutdown. The close of the
 * group then throws the cause: the lifecycle reports it as an error of the service, and the exit code is 1.
 * @param options - The path of Node, the entry of the sink, the env file and the port of the API.
 * @param ports - The host: `nodeHostPorts()` in the program, `fakeHost().ports` in a test.
 * @returns The declaration.
 */
export const declareSupervisor = (options: SupervisorOptions, ports: HostPorts): ServiceBuilder => {
  const limit = options.failedStarts ?? FAILED_STARTS;
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError(`failedStarts must be a whole number of 1 or more, not ${limit}`);
  let life: Lifecycle | undefined;
  let gaveUp: string | undefined;
  const stopNow = (): void => {
    if (gaveUp !== undefined) void life?.shutdown(gaveUp);
  };
  const starts = watchStarts(ports, limit, (cause) => {
    gaveUp = cause;
    stopNow();
  });
  const group = superviseGroup(sinkGroupSpec(options, ports), starts.ports, { notesInLog: true });
  const giveUp: TransportImpl = {
    start: (_signal, running) => {
      life = running;
      // The last failed start can come before the worker has the lifecycle.
      stopNow();
    },
    stopIntake: () => undefined,
    drain: () => undefined,
    inFlight: () => 0,
    close: () => undefined,
  };
  const none = { system: null, knobs: {}, operations: {} };
  // The runtime has no defaults: a declaration with no policies fails in run(). The policies are those of the sink.
  return service(`${SERVICE_NAME}-supervisor`)
    .trigger("parent-exit")
    .dependency("discovery", none, discoveryHandle(options.port, ports))
    .dependency("group", none, {
      connect: () => group.start(),
      close: async () => {
        starts.stop();
        await group.stop();
        if (gaveUp !== undefined) throw new Error(gaveUp);
      },
    })
    .worker("give-up", {}, giveUp)
    .readiness({ type: "debounce", interval: s(5), failAfter: 3, recoverAfter: 1 })
    .liveness({ type: "window", failAfter: s(45) })
    .startup(s(30))
    .profile(options.profile);
};
