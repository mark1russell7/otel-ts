/**
 * The check of the retention rules before a restart: `checkRetention`, the limit of the host and the command `otel-sink check`.
 *
 * A bug class: a rules file with a sum above the limit went to a live sink. The sink refused it at each start, and nobody
 * knew the problem before the restart.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeHost } from "@mark1russell7/service/testing";
import { createPrinter } from "@mark1russell7/text/print";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { SINK_ENTRY } from "../test/supervisor.test-util.ts";
import { checkCommand } from "./check.ts";
import { DEFAULT_RETENTION, HARD_LIMIT_BYTES, checkRetention, limitBytesOf, profileRuleOf, retentionOf, type RetentionRules } from "./retention.ts";
import { openStore } from "./store.ts";

const undo: (() => void)[] = [];
afterEach(() => {
  for (const each of undo.splice(0).reverse()) each();
});

const MiB = 1024 * 1024;
const DAY = 86_400_000;
/** The rules with a size of the spans. The other sizes have the sum 416 MiB. */
const rulesOf = (spansBytes: number): string =>
  JSON.stringify({
    spans: { maxAgeMs: 3 * DAY, maxBytes: spansBytes },
    logs: { maxAgeMs: 3 * DAY, maxBytes: 224 * MiB },
    points: { maxAgeMs: 7 * DAY, maxBytes: 128 * MiB },
    events: [{ pattern: "deploy.*", maxAgeMs: 30 * DAY, maxBytes: 64 * MiB }],
  });
/** A size of the spans of 4 GiB gives the sum 4731174912, more than the default limit */
const TOO_MUCH = rulesOf(4096 * MiB);
const GOOD = rulesOf(256 * MiB);

describe("checkRetention", () => {
  it("gives the problem of a sum above the limit, and no problem under a higher limit", () => {
    expect(checkRetention(TOO_MUCH).problems).toEqual(["the sum of maxBytes is 4731174912, more than the hard limit 1073741824"]);
    expect(checkRetention(TOO_MUCH, 5120 * MiB)).toEqual({ problems: [], bytes: (4096 + 416 + 192) * MiB });
    expect(checkRetention(GOOD)).toEqual({ problems: [], bytes: (256 + 416 + 192) * MiB });
    expect(checkRetention(undefined).problems).toEqual([]);
  });

  it("gives each problem of a file, and a problem for a text that is not JSON", () => {
    expect(checkRetention(JSON.stringify({ spans: { maxAgeMs: 0, maxBytes: 1 }, events: [null], profiles: null })).problems).toEqual([
      "profiles: the rule must be an object",
      "spans: maxAgeMs must be a positive finite number",
      "events[0]: the rule must be an object",
    ]);
    expect(checkRetention("{").problems).toHaveLength(1);
    expect(checkRetention("[]").problems).toEqual(["the retention rules must be a JSON object"]);
  });

  it("agrees with the start of the store for each text", () => {
    const size = fc.oneof(fc.integer({ min: -1, max: 2 * HARD_LIMIT_BYTES }), fc.constantFrom(null, "1", 1.5));
    const rule = fc.oneof({ weight: 6, arbitrary: fc.record({ maxAgeMs: fc.constantFrom(DAY, DAY, DAY, 0), maxBytes: size, pattern: fc.constantFrom("a", "b.*", "*") }) }, { weight: 1, arbitrary: fc.constantFrom(null, 3, "x") });
    const file = fc.record({ spans: rule, logs: rule, points: rule, profiles: rule, events: fc.array(rule, { maxLength: 2 }), metrics: fc.array(rule, { maxLength: 2 }) }, { requiredKeys: [] });
    fc.assert(
      fc.property(file, fc.constantFrom(HARD_LIMIT_BYTES, 4 * HARD_LIMIT_BYTES), (value, limitBytes) => {
        const text = JSON.stringify(value);
        let starts = true;
        try {
          openStore(":memory:", { rules: retentionOf(text), limitBytes }).close();
        } catch {
          starts = false;
        }
        expect(checkRetention(text, limitBytes).problems.length === 0).toBe(starts);
      }),
      { numRuns: 60 },
    );
  });
});

describe("the limit of the host", () => {
  it("is 1 GiB with no setting, and refuses a text that is not a count of bytes", () => {
    expect([limitBytesOf(undefined), limitBytesOf(""), limitBytesOf("5368709120")]).toEqual([1024 * MiB, 1024 * MiB, 5120 * MiB]);
    for (const text of ["0", "-1", "1.5", "4GiB", "1e9", "99999999999999999999"]) expect(() => limitBytesOf(text)).toThrow(/positive whole number of bytes/);
  });

  it("lets a store open with rules above 1 GiB, and holds the rule of the profiles in the limit", () => {
    const rules = retentionOf(TOO_MUCH);
    expect(() => openStore(":memory:", { rules })).toThrow(/more than the hard limit 1073741824/);
    const store = openStore(":memory:", { rules, limitBytes: 4731174912 + 1000 });
    undo.push(() => store.close());
    expect(store.rules.profiles?.maxBytes).toBe(1000);
    expect(() => openStore(":memory:", { limitBytes: Number.NaN })).toThrow(/limitBytes/);
    const full: RetentionRules = { ...DEFAULT_RETENTION, spans: { maxAgeMs: DAY, maxBytes: 4096 * MiB } };
    expect(profileRuleOf(full).maxBytes).toBe(0);
  });
});

describe("otel-sink check", () => {
  /** This function does the command on a fake host, and gives its exit code and its text. */
  const run = async (words: readonly string[], files: Record<string, string>, env: Record<string, string> = {}): Promise<{ code: number; text: string }> => {
    let text = "";
    const to = { write: (part: string) => ((text += part), true) };
    const code = await checkCommand(words, fakeHost({ files, env }).ports, createPrinter({ out: to, err: to }));
    return { code, text };
  };

  it("gives 1 and the problem for a sum above the limit, and 0 for good rules", async () => {
    const bad = await run(["/r.json"], { "/r.json": TOO_MUCH });
    expect(bad.code).toBe(1);
    expect(bad.text).toContain("/r.json: the sum of maxBytes is 4731174912, more than the hard limit 1073741824");
    const good = await run(["/r.json"], { "/r.json": GOOD });
    expect(good.code).toBe(0);
    expect(good.text).toContain("the rules are good");
  });

  it("reads the rules file and the limit from the env file, before the environment", async () => {
    const files = { "/sink.env": "SINK_RETENTION=/r.json\nSINK_LIMIT_BYTES=5368709120\n", "/r.json": TOO_MUCH };
    expect((await run(["--env-file=/sink.env"], files, { SINK_LIMIT_BYTES: "1" })).code).toBe(0);
    expect((await run(["--env-file", "/sink.env"], { ...files, "/sink.env": "SINK_RETENTION=/r.json\n" })).code).toBe(1);
    expect((await run([], files, { SINK_RETENTION: "/r.json" })).code).toBe(1);
    expect((await run([], files)).text).toContain("the default rules");
  });

  it("gives 1 for a file that does not exist and for a limit that is not a count, and 2 for words that are not known", async () => {
    expect(await run(["/none.json"], {})).toMatchObject({ code: 1, text: expect.stringContaining("/none.json does not exist") as string });
    expect(await run(["--env-file=/none.env"], {})).toMatchObject({ code: 1, text: expect.stringContaining("/none.env does not exist") as string });
    expect(await run([], {}, { SINK_LIMIT_BYTES: "4GiB" })).toMatchObject({ code: 1, text: expect.stringContaining("positive whole number") as string });
    expect((await run(["--fast"], {})).code).toBe(2);
    expect((await run(["a", "b"], {})).code).toBe(2);
  });

  it("gives 1 for an env file with a bad line, because its settings are not known", async () => {
    const bad = await run(["--env-file=/sink.env"], { "/sink.env": 'SINK_RETENTION="/r.json\n', "/r.json": TOO_MUCH });
    expect(bad.code).toBe(1);
    expect(bad.text).toContain("the env file /sink.env has bad lines");
  });

  it("is a command of the program", { timeout: 60_000 }, () => {
    const folder = mkdtempSync(join(tmpdir(), "otel-sink-check-"));
    undo.push(() => rmSync(folder, { recursive: true, force: true }));
    writeFileSync(join(folder, "bad.json"), TOO_MUCH);
    writeFileSync(join(folder, "good.json"), GOOD);
    const check = (file: string) => spawnSync(process.execPath, [SINK_ENTRY, "check", join(folder, file)], { encoding: "utf8", env: { PATH: process.env["PATH"], HOME: folder, USERPROFILE: folder } });
    const bad = check("bad.json");
    expect([bad.status, bad.stderr + bad.stdout]).toEqual([1, expect.stringContaining("the sum of maxBytes is 4731174912")]);
    expect(check("good.json").status).toBe(0);
  });
});
