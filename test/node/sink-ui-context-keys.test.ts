import { describe, expect, it } from "vitest";
import { CONTEXT_FIRST } from "../../packages/otel-sink-ui/src/model.ts";
import { COMMON_CONTEXT_KEYS } from "../../src/context.ts";

describe("the context keys of the sink views", () => {
  it("have each common context key, so the details of a record show it first", () => {
    expect([...COMMON_CONTEXT_KEYS.rules.keys()].filter((key) => !CONTEXT_FIRST.includes(key))).toEqual([]);
  });
});
