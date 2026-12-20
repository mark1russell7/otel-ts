import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { jsonPathOf } from "./tables.ts";

/** The value that SQLite gives for an attribute key in the JSON text of some attributes, or null */
const read = (db: DatabaseSync, attributes: object, key: string): unknown =>
  db.prepare("SELECT json_extract(?, ?) AS value").get(JSON.stringify(attributes), jsonPathOf(key))?.["value"];

/**
 * An attribute key: the characters that a JSON path or a JSON text can read in a special way, or each string. No key
 * holds U+0000, because SQLite ends the label of a path there.
 */
const KEY = fc
  .oneof(fc.string({ unit: fc.constantFrom(".", '"', "\\", "$", "[", "]", "#", "a", "b", " ", "\n", "é", "😀"), maxLength: 8 }), fc.string({ unit: "binary", maxLength: 8 }))
  .filter((key) => !key.includes("\u0000"));

describe("the JSON path of an attribute key", () => {
  it("selects a key that holds a dot, a quote and a backslash, and not the nested key of the same parts", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const key = 'a."\\b';
      expect(read(db, { a: { b: "nested" }, [key]: "flat" }, key)).toBe("flat");
      expect(read(db, { a: { b: "nested" } }, key)).toBeNull();
      expect(read(db, { "a.b": "dot" }, "a.b")).toBe("dot");
      expect(read(db, { a: { b: "nested" } }, "a.b")).toBeNull();
    } finally {
      db.close();
    }
  });

  it("selects the same key in SQLite JSON, for random keys", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const property = fc.property(fc.uniqueArray(KEY, { minLength: 1, maxLength: 6 }), KEY, (keys, other) => {
        const attributes = Object.fromEntries(keys.map((key, index) => [key, `value ${index}`]));
        for (const [index, key] of keys.entries()) expect(read(db, attributes, key)).toBe(`value ${index}`);
        if (!keys.includes(other)) expect(read(db, attributes, other)).toBeNull();
      });
      for (const seed of seedsFrom(process.env["SEED"], [seedOf("otel-sink: the JSON path of an attribute key")])) fc.assert(property, { seed, numRuns: 500 });
    } finally {
      db.close();
    }
  });

  it("has one copy in the sources of the sink: the function in tables.ts", () => {
    // A path of a key starts with `$.` and then a quote or a value of a template. A comment line is not a copy.
    const inline = /\$\.(?:\\?"|\$\{)|["'`]\$\.["'`]\s*\+/;
    const folder = new URL(".", import.meta.url);
    const found = readdirSync(folder, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && !/\.test(?:-util)?\.ts$/.test(file))
      .flatMap((file) =>
        readFileSync(new URL(file, folder), "utf8")
          .split("\n")
          .filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line) && inline.test(line))
          .map((line) => `${file}: ${line.trim()}`),
      );
    expect(found).toEqual(["tables.ts: export const jsonPathOf = (key: string): string => `$.${JSON.stringify(key)}`;"]);
  });
});
