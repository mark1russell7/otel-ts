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
 * - The supervisor restarts the sink after an exit, with a backoff of 1 s that doubles to 1 min.
 * - The lock of the program lets one supervisor start the sink. A second supervisor waits for the lock. A lock of a
 *   process that is not alive is stale, and the next supervisor removes it.
 * - The discovery file `otel-sink.json` names the supervisor, so `otel-sink service stop` stops the tree: the supervisor
 *   and the sink. The group writes `sink.json` for the child.
 */
import { service } from "@mark1russell7/service";
import type { Profile, ServiceBuilder } from "@mark1russell7/service";
import type { GroupSpec, HostPorts } from "@mark1russell7/service/host";
import { superviseGroup } from "@mark1russell7/service/host";
import { SERVICE_NAME, discoveryHandle, sinkStateDir, type SinkServiceOptions } from "./service.ts";

/** This name is the name of the program of the sink in the group. Its log is `logs/sink.log`, and its discovery file `sink.json`. */
export const SINK_PROGRAM = "sink";

/** This variable tells the sink that a supervisor started it. Then the sink writes no discovery file, and it obeys its IPC channel. */
export const SUPERVISED_ENV = "OTEL_SINK_SUPERVISED";

/** These are the options of the supervisor: the program of the sink, the port of its API, and the profile of the shutdown. */
export interface SupervisorOptions extends SinkServiceOptions {
  /** This number is the port of the API of the sink. The discovery file names it. */
  readonly port: number;
  /** This profile gives the phases of the shutdown and the effect of a second signal, as for the sink. */
  readonly profile: Profile;
}

const s = (value: number) => ({ value, unit: "s" as const });

/**
 * This function gives the group of the supervisor: one program, the sink. The env file goes to the sink at each start,
 * so a change of the file takes effect at the next start of the sink.
 * @param options - The path of Node, the entry of the sink and the env file.
 * @param ports - The host: its platform and its home folder.
 * @returns The spec of the group.
 */
export const sinkGroupSpec = (options: SinkServiceOptions, ports: Pick<HostPorts, "platform" | "homeDir">): GroupSpec => ({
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
    },
  ],
});

/**
 * This function declares the service of the supervisor. It starts nothing: the entry uses `run()`.
 * Its first dependency writes the discovery file with the process ID of the supervisor and the port of the sink.
 * Its second dependency is the group: its connect starts the sink, and its close stops the sink.
 * @param options - The path of Node, the entry of the sink, the env file and the port of the API.
 * @param ports - The host: `nodeHostPorts()` in the program, `fakeHost().ports` in a test.
 * @returns The declaration.
 */
export const declareSupervisor = (options: SupervisorOptions, ports: HostPorts): ServiceBuilder => {
  const group = superviseGroup(sinkGroupSpec(options, ports), ports, { notesInLog: true });
  const none = { system: null, knobs: {}, operations: {} };
  // The runtime has no defaults: a declaration with no policies fails in run(). The policies are those of the sink.
  return service(`${SERVICE_NAME}-supervisor`)
    .trigger("parent-exit")
    .dependency("discovery", none, discoveryHandle(options.port, ports))
    .dependency("group", none, {
      connect: () => group.start(),
      close: () => group.stop(),
    })
    .readiness({ type: "debounce", interval: s(5), failAfter: 3, recoverAfter: 1 })
    .liveness({ type: "window", failAfter: s(45) })
    .startup(s(30))
    .profile(options.profile);
};
