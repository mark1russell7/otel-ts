import { migrate, openDatabase } from "@mark1russell7/sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { nanos } from "./fixtures.test-util.ts";
import { profileRows, type ProfilesExport } from "./profile-otlp.ts";
import { MIGRATIONS, openStore, type Store } from "./store.ts";

const T0 = Date.UTC(2026, 11, 20, 12);
const MS = 1_000_000;

/** The count of the functions, the locations and the stacks of the dictionary of the fixed profiles */
const FUNCTIONS = 48;
const STACKS = 240;
/** The count of the samples of each fixed profile. Profile `p` has the stacks from `5p`, so two neighbours share most stacks. */
const SAMPLES = 60;

/**
 * The dictionary of the fixed profiles: one function and one location for each index, and stacks of 4 to 19 frames.
 * The frames of each stack come from a fixed formula, so each run has the same stacks.
 */
const dictionary = (): NonNullable<ProfilesExport["dictionary"]> => {
  const names = Array.from({ length: FUNCTIONS }, (_, i) => `function${i}`);
  const files = Array.from({ length: FUNCTIONS }, (_, i) => `/srv/app/dist/module${i % 12}/part${i}.js`);
  return {
    stringTable: ["", "cpu", "nanoseconds", ...names, ...files],
    functionTable: [{}, ...names.map((_, i) => ({ nameStrindex: 3 + i, filenameStrindex: 3 + FUNCTIONS + i }))],
    locationTable: [{}, ...names.map((_, i) => ({ lines: [{ functionIndex: i + 1, line: 10 + i }] }))],
    stackTable: [
      {},
      // The first two frames are the digits of `s` in base `FUNCTIONS`, so each stack is different.
      ...Array.from({ length: STACKS }, (_, s) => ({
        locationIndices: Array.from({ length: 4 + (s % 16) }, (_, k) => 1 + (k === 0 ? s % FUNCTIONS : k === 1 ? Math.floor(s / FUNCTIONS) : (s * 7 + k * 13) % FUNCTIONS)),
      })),
    ],
  };
};

/** The export of profile `p`: one service, the samples of the stacks from `5p` to `5p + SAMPLES - 1` */
const fixedExport = (p: number): ProfilesExport => {
  const timeMs = T0 + p * 60_000;
  return {
    resourceProfiles: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: "api" } }] },
        scopeProfiles: [
          {
            scope: { name: "@mark1russell7/otel-ts", version: "1.0.0" },
            profiles: [
              {
                sampleType: { typeStrindex: 1, unitStrindex: 2 },
                periodType: { typeStrindex: 1, unitStrindex: 2 },
                period: 10 * MS,
                timeUnixNano: nanos(timeMs),
                durationNano: nanos(10_000),
                profileId: Buffer.from((p + 1).toString(16).padStart(32, "0"), "hex").toString("base64"),
                samples: Array.from({ length: SAMPLES }, (_, s) => ({
                  stackIndex: 1 + ((p * 5 + s) % STACKS),
                  values: [10 * MS, 20 * MS],
                  timestampsUnixNano: [nanos(timeMs + s), nanos(timeMs + s + 1)],
                })),
              },
            ],
          },
        ],
      },
    ],
    dictionary: dictionary(),
  };
};

const withStore = <T>(path: string, run: (store: Store) => T): T => {
  const store = openStore(path);
  try {
    return run(store);
  } finally {
    store.close();
  }
};

const insertFixed = (store: Store, count: number): void => {
  for (let p = 0; p < count; p++) store.insert({ profiles: profileRows(fixedExport(p)) });
};

const folder = mkdtempSync(join(tmpdir(), "otel-sink-profile-size-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe("the size of the profiles", () => {
  it("counts each stack once: two profiles with the same stacks add less than two times the size of one", () => {
    withStore(":memory:", (store) => {
      store.insert({ profiles: profileRows(fixedExport(0)) });
      expect(Number(store.db.prepare("SELECT COUNT(*) AS n FROM stacks").get()?.["n"])).toBe(SAMPLES);
      const one = store.sizes().profiles.bytes;
      // The same stacks in a second profile: only the profile row and its sample rows are new
      store.insert({ profiles: profileRows(fixedExport(0)) });
      const two = store.sizes().profiles.bytes;
      expect(two).toBeLessThan(2 * one);
      // The stack bytes are the most of a profile, so the second profile adds less than half of the first
      expect(two - one).toBeLessThan(one / 2);
    });
  });

  it("takes the bytes of a stack off the size when the last sample of the stack goes", () => {
    withStore(":memory:", (store) => {
      insertFixed(store, 1);
      const one = store.sizes().profiles.bytes;
      insertFixed(store, 3);
      // The delete of all the profiles leaves no stack, and the size of the profiles is 0 again
      store.db.exec("DELETE FROM profiles");
      expect(store.sizes().profiles).toEqual({ rows: 0, bytes: 0 });
      expect(Number(store.db.prepare("SELECT COUNT(*) AS n FROM stacks").get()?.["n"])).toBe(0);
      insertFixed(store, 1);
      expect(store.sizes().profiles.bytes).toBe(one);
    });
  });

  // The gate of the count: the hard limit holds only when the count of the store is not less than the bytes on disk.
  const dbstat = (() => {
    const store = openStore(":memory:");
    try {
      store.db.prepare("SELECT 1 FROM dbstat LIMIT 1").get();
      return true;
    } catch {
      return false;
    } finally {
      store.close();
    }
  })();
  it.skipIf(!dbstat)("counts not less than the bytes on disk of the tables and the indexes of the profiles, on the fixed profiles", () => {
    withStore(":memory:", (store) => {
      for (const count of [1, 8, 40]) {
        insertFixed(store, count);
        const counted = store.sizes().profiles.bytes;
        const disk = Number(
          store.db
            .prepare(
              `SELECT SUM(pgsize - unused) AS used FROM dbstat
                 WHERE name IN (SELECT name FROM sqlite_schema WHERE tbl_name IN ('profiles', 'samples', 'stacks'))`,
            )
            .get()?.["used"],
        );
        expect(disk).toBeGreaterThan(0);
        expect(counted).toBeGreaterThanOrEqual(disk);
        store.db.exec("DELETE FROM profiles");
      }
    });
  });

  it("recounts the profiles of a file from before the count of each stack once", () => {
    // The size that a new file counts for the fixed profiles
    const expected = withStore(":memory:", (store) => {
      insertFixed(store, 6);
      return store.sizes().profiles;
    });
    // A file at the schema before the step: each profile counts the frames of each of its samples again
    const source = join(folder, "source.db");
    withStore(source, (store) => insertFixed(store, 6));
    const old = join(folder, "old.db");
    const db = openDatabase(old, { makeFolder: true });
    try {
      db.exec("PRAGMA auto_vacuum = INCREMENTAL");
      migrate(db, MIGRATIONS.slice(0, 5), { name: "otel-sink" });
      db.exec(`ATTACH DATABASE '${source}' AS source`);
      const stackText = "length(CAST(st.hash AS BLOB)) + length(CAST(st.frames AS BLOB))";
      db.exec(`INSERT INTO resources (id, hash, attributes) SELECT id, hash, attributes FROM source.resources;
        INSERT INTO scopes (id, name, version) SELECT id, name, version FROM source.scopes;
        INSERT INTO stacks (id, hash, frames) SELECT id, hash, frames FROM source.stacks;
        INSERT INTO stacks (hash, frames) VALUES ('${"0".repeat(64)}', '[]');
        INSERT INTO profiles (id, profile_id, service, time_ns, duration_ns, sample_type, sample_unit, period, resource_id, scope_id, bytes)
          SELECT p.id, p.profile_id, p.service, p.time_ns, p.duration_ns, p.sample_type, p.sample_unit, p.period, p.resource_id, p.scope_id,
            p.bytes + (SELECT SUM(${stackText}) FROM source.samples s JOIN source.stacks st ON st.id = s.stack_id WHERE s.profile = p.id)
          FROM source.profiles p;
        INSERT INTO samples (profile, stack_id, count, total, offsets_us) SELECT profile, stack_id, count, total, offsets_us FROM source.samples;`);
      expect(Number(db.prepare("SELECT bytes FROM sizes WHERE signal = 'profiles'").get()?.["bytes"])).toBeGreaterThan(2 * expected.bytes);
    } finally {
      db.close();
    }
    withStore(old, (store) => {
      expect(store.sizes().profiles).toEqual(expected);
      // A stack with no sample goes in the step, so a later insert and delete keep the count exact
      store.db.exec("DELETE FROM profiles");
      expect(store.sizes().profiles).toEqual({ rows: 0, bytes: 0 });
    });
  });
});
