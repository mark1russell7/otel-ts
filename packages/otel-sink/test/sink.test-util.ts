/**
 * The start of a sink in a test. Each server listens on the port 0, and the test reads the port that the server got.
 * Thus no other process can take the port between a pick and a listen.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ChildServerError, startChildServer, type ChildServer } from "@mark1russell7/rigor-testkit/child";
import { embeddedProcess } from "@mark1russell7/service";
import { declare, type Options } from "../src/index.ts";
import { watchListens } from "./listens.test-util.ts";

/** A sink in the process of the test */
export interface StartedSink {
  readonly life: Awaited<ReturnType<ReturnType<typeof declare>["run"]>>;
  /** The port of the API */
  readonly port: number;
  /** The port of the probes */
  readonly probePort: number;
}

/**
 * This function starts a sink in the process of the test, and gives the ports that it got. `run()` also resolves after
 * a failed start, so this function reads the state of the service, and rejects with the cause.
 */
export const startSink = async (options: Omit<Options, "port" | "probePort">): Promise<StartedSink> => {
  const ports: number[] = [];
  const stopWatch = watchListens((port) => ports.push(port));
  let life: StartedSink["life"];
  try {
    // embeddedProcess() adds no signal handler and does not end the process of the test
    life = await declare({ ...options, port: 0, probePort: 0 }).run({ process: embeddedProcess() });
  } finally {
    stopWatch();
  }
  if (life.state !== "running") {
    await life.done;
    throw new Error(`the sink did not start: ${life.errors.join(", ")}`);
  }
  // The server of the probes listens before the API: a probe can thus read the startup
  const [probePort, port, ...others] = ports;
  if (probePort === undefined || port === undefined || others.length > 0) {
    await life.shutdown("the ports of the sink are not known");
    throw new Error(`the sink has the ports ${ports.join(", ")}, not one of the probes and one of the API`);
  }
  return { life, port, probePort };
};

const LISTEN_REPORT = new URL("./listen-report.test-util.ts", import.meta.url).href;

/** The start of the program of the sink in a child process. `env` gives `PORT=0` and `PROBE_PORT=0`. */
export interface SinkProgram {
  /** The arguments of `node`: the program and its options */
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** This function starts the program of the sink, and gives the port of its API. It rejects with the output of the program. */
export const startProgram = async ({ args, cwd, env }: SinkProgram): Promise<ChildServer> => {
  try {
    return await startChildServer({
      command: process.execPath,
      args: ["--import", LISTEN_REPORT, ...args],
      ...(cwd === undefined ? {} : { cwd }),
      env,
      // The first server is the server of the probes
      report: { from: "stderr", pattern: /^server 2 listens on the port (\d+)$/ },
      timeoutMs: 30_000,
      stopGraceMs: 20_000,
    });
  } catch (error) {
    if (!(error instanceof ChildServerError)) throw error;
    throw new Error(`the sink did not start: ${error.message}\n${error.output}`, { cause: error });
  }
};

/** This function starts the command `otel-sink` with its files in `folder`, and waits until its API answers. */
export const startCommand = async (folder: string, env: Readonly<Record<string, string>>): Promise<ChildServer> => {
  const server = await startProgram({
    args: [fileURLToPath(new URL("../src/main.ts", import.meta.url))],
    env: { PATH: process.env["PATH"] ?? "", HOME: folder, USERPROFILE: folder, XDG_STATE_HOME: folder, SINK_DB: join(folder, "sink.db"), PORT: "0", PROBE_PORT: "0", ...env },
  });
  const health = await fetch(`http://127.0.0.1:${String(server.port)}/api/health`).then(
    (answer) => answer.status,
    (error: unknown) => error,
  );
  if (health === 200) return server;
  await server.stop();
  throw new Error(`the sink did not start: /api/health gave ${String(health)}\n${server.output()}`);
};

/** This function stops a command of `startCommand`, and waits for its exit. A command that ignores SIGTERM is a fault. */
export const stopCommand = async (server: ChildServer): Promise<void> => {
  const { signal } = await server.stop();
  if (signal === "SIGKILL") throw new Error(`the sink did not stop on SIGTERM\n${server.output()}`);
};
