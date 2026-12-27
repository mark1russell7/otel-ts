/**
 * One child of the heap probe (`bench/heap-probe.ts`). It does the work of `bench/memory-child.ts`, with two changes.
 * The harness modules come from the folder of `--harness`, so one run can compare two installs of the harness. The child
 * reads its heap three times, so one child gives the read after one, two and three full GCs.
 *
 * Start it with the Node flags of `bench/memory-child.ts`. It prints one JSON line with its time and its three reads.
 * The case `api` loads only `@opentelemetry/api`, and `context` starts `startNodeContext()`.
 */
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The built file of the case `context`. The path is a value, so the typecheck does not need a build. */
const NODE_CONTEXT = "../dist/node-context.js";

const at = performance.now();
const option = (name: string): string => {
  const index = process.argv.indexOf(name);
  const value = index === -1 ? undefined : process.argv[index + 1];
  if (value === undefined) throw new Error(`heap-probe-child: give ${name} a value.`);
  return value;
};
const harness = createRequire(join(resolve(option("--harness")), "package.json"));
const load = (specifier: string): Promise<unknown> => import(pathToFileURL(harness.resolve(specifier)).href);
// The same two packages that the child of the gate imports, in the same order.
const { heapAfterGc } = (await load("@mark1russell7/rigor-bench/fresh")) as typeof import("@mark1russell7/rigor-bench/fresh");
const { createPrinter } = (await load("@mark1russell7/text/print")) as typeof import("@mark1russell7/text/print");

const kind = option("--case");
const { trace } = await import("@opentelemetry/api");
let stop = (): Promise<void> => Promise.resolve();
if (kind === "context") {
  const { startNodeContext } = (await import(NODE_CONTEXT)) as typeof import("../src/node-context.ts");
  const started = startNodeContext({ serviceName: "memory-gate", env: {} });
  stop = () => started.shutdown();
} else if (kind !== "api") {
  throw new Error(`heap-probe-child: the case is api or context, not ${JSON.stringify(kind)}.`);
}
trace.getTracer("memory-gate").startSpan("one").end();
const ms = performance.now() - at;
// Each read starts one full GC, also with a harness that has no option. Thus the reads come after one, two and three GCs.
const first = heapAfterGc({ maxGcs: 1 });
const second = heapAfterGc({ maxGcs: 1 });
const third = heapAfterGc({ maxGcs: 1 });
createPrinter({ out: process.stdout, err: process.stderr }).line(JSON.stringify({ ms, heaps: [first, second, third] }));
await stop();
