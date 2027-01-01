/** The start of the supervisor of the sink in a test, with the lines that its command writes to the standard error */
import { fileURLToPath } from "node:url";
import { embeddedProcess, localDev, type Lifecycle } from "@mark1russell7/service";
import { nodeHostPorts, type HostPorts } from "@mark1russell7/service/host";
import { createPrinter } from "@mark1russell7/text/print";
import { serviceErrors } from "../src/service-errors.ts";
import { DEFAULT_SINK_PORT } from "../src/service.ts";
import { declareSupervisor, type SupervisorOptions } from "../src/supervise.ts";

/** A supervisor in the process of the test */
export interface StartedSupervisor {
  readonly life: Lifecycle;
  /** This function gives the text of its standard error. */
  readonly err: () => string;
}

/** This function starts the supervisor on the ports of a host, with the error lines of the command `otel-sink`. */
export const startSupervisor = async (options: Omit<SupervisorOptions, "profile">, ports: HostPorts): Promise<StartedSupervisor> => {
  let err = "";
  const printer = createPrinter({ out: { write: () => true }, err: { write: (text: string) => ((err += text), true) } });
  // embeddedProcess() adds no signal handler and does not end the process of the test
  const life = await declareSupervisor({ ...options, profile: localDev }, ports).run({ process: embeddedProcess(), record: serviceErrors(printer), telemetry: false });
  return { life, err: () => err };
};

/** The entry of the command `otel-sink` in the source */
export const SINK_ENTRY: string = fileURLToPath(new URL("../src/main.ts", import.meta.url));

const LISTEN_REPORT = new URL("./listen-report.test-util.ts", import.meta.url).href;

/**
 * This function gives the ports of the real host, with the files of the service in `folder`. The sink is a real process. It
 * listens on the port 0, so no other process can take its port. It writes the port that it got. The supervisor knows only
 * the default port, and a request of it goes to the port that the sink got.
 */
export const hostOf = (folder: string, env: Readonly<Record<string, string>>): HostPorts => {
  const host = nodeHostPorts();
  let port: string | undefined;
  return {
    ...host,
    homeDir: folder,
    env: { PATH: process.env["PATH"], HOME: folder, USERPROFILE: folder, XDG_STATE_HOME: folder, SINK_DB: `${folder}/sink.db`, PORT: String(DEFAULT_SINK_PORT), PROBE_PORT: "0", NODE_OPTIONS: `--import=${LISTEN_REPORT}`, ...env },
    processes: {
      ...host.processes,
      spawn: (request) => {
        let text = "";
        port = undefined;
        const child = host.processes.spawn({ ...request, env: { ...request.env, PORT: "0" } });
        child.onOutput((_stream, chunk) => {
          text += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
          // The first server is the server of the probes
          port ??= /^server 2 listens on the port (\d+)$/m.exec(text)?.[1];
        });
        return child;
      },
    },
    net: {
      ...host.net,
      httpText: async (url, timeout, limit) => {
        if (port === undefined) return null;
        const real = new URL(url);
        real.port = port;
        return (await host.net.httpText?.(real.href, timeout, limit)) ?? null;
      },
    },
  };
};
