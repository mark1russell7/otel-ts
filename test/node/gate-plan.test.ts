import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TABLE } from "../../bench/gate-plan.ts";
import { inputsOfEach, planOf, type Inputs } from "../../bench/gate-walk.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const IDS = TABLE.gates.map(({ id }) => id);
const inputs = inputsOfEach(ROOT, TABLE);

/** This function gives the gates that a change starts. */
function started(changed: readonly string[], lock: (npm: Inputs["npm"]) => string | undefined = () => undefined): string[] {
  return [...planOf(TABLE, inputs, changed, lock)].flatMap(([id, reason]) => (reason === undefined ? [] : [id]));
}

describe("the gates that a change starts", () => {
  it("come from a walk that does not fail", () => {
    expect(inputs.filter((found) => typeof found === "string")).toEqual([]);
  });

  it.each([
    ["cpu", ["bench/cpu.ts", "bench/cpu-child.ts", "src/node-profile.ts", "src/profile-dictionary.ts", "tsconfig.json"]],
    ["memory", ["bench/memory.ts", "bench/memory-child.ts", "src/node-context.ts", "src/node-exporters.ts", "tsconfig.json"]],
    ["prune", ["packages/otel-sink/bench/prune.ts", "packages/otel-sink/bench/prune-child.ts", "packages/otel-sink/src/store.ts", "packages/otel-sink/src/log-start.ts", "packages/otel-sink/src/retention.ts"]],
    ["queries", ["packages/otel-sink/bench/queries-child.ts", "packages/otel-sink/src/query.ts", "packages/otel-sink/src/logql.ts"]],
    ["heap-probe", ["bench/heap-probe.ts", "bench/heap-probe-child.ts", "bench/heap-probe-read.ts"]],
    ["profiles", ["bench/profiles-size.ts"]],
  ])("start %s for its workflow, its programs and their imports", (id, files) => {
    for (const file of [`.github/workflows/measure-${id}.yml`, ...files]) expect(started([file]), file).toContain(id);
  });

  it("hold the gate of each input file, for each gate", () => {
    const missed = TABLE.gates.flatMap(({ id }, at) => {
      const found = inputs[at];
      if (found === undefined || typeof found === "string") return [`${id}: ${found ?? "no inputs"}`];
      return found.files.filter((file) => !started([file]).includes(id)).map((file) => `${id}: ${file}`);
    });
    expect(missed).toEqual([]);
  });

  it("are none for a file that no gate loads", () => {
    expect(started(["README.md", ".changeset/a.md", ".github/workflows/ci.yml", "src/inspector-view.ts", "bench/entry-size.ts", "packages/otel-sink-ui/src/index.ts", "test/node/pull.test.ts"])).toEqual([]);
  });

  it("are only the gates that load a file", () => {
    expect(started(["packages/otel-sink/src/query.ts"])).toEqual(["queries"]);
    expect(started(["src/node-context.ts"])).toEqual(["memory"]);
  });

  it("are all gates for a path that the plan does not know, and for a change of the plan", () => {
    for (const path of ["new-folder/new-file.xyz", ".npmrc", ...TABLE.plan]) expect(started([path]), path).toEqual(IDS);
  });

  it("are the gates of a package with a new version in the lock file", () => {
    const uses = (folder: string, name: string) => (npm: Inputs["npm"]) => (npm.get(folder)?.includes(name) ? name : undefined);
    expect(started(["pnpm-lock.yaml"], uses("packages/otel-sink", "@mark1russell7/sqlite"))).toEqual(["prune", "queries"]);
    expect(started(["pnpm-lock.yaml"], uses(".", "typescript"))).toEqual(["cpu", "memory"]);
    expect(started(["pnpm-lock.yaml"], uses(".", "vitest"))).toEqual([]);
  });
});
