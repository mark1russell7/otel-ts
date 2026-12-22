// @vitest-environment happy-dom
/**
 * The contract test of the catalog components: one test goes over all the records of the package. Each view of the page
 * has a record. Each record passes `validate` of splay, each fit fixture passes, each misfit fixture names its field, the
 * export of its module exists, and a mount removes its nodes and its listeners when it is destroyed.
 */
import { checkCatalog, checkRecord, checkRecordTests, describe as describeRecord, list, rank, validate, type ComponentRecord } from "@mark1russell7/splay/catalog";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { cleanPages, stubCanvas, until, watchListeners } from "../../test/happy-dom.ts";
import { TAB_IDS } from "../model.ts";
import { sampleQuery } from "../sample.ts";
import * as entry from "./index.ts";
import * as mounts from "./mount.tsx";
import { SINK_RECORD_OF, SINK_RECORDS } from "./records.ts";

const here = dirname(fileURLToPath(import.meta.url));
const NOW = Date.UTC(2026, 11, 5, 15, 0, 0);
const RECORDS: readonly ComponentRecord[] = SINK_RECORDS;

beforeAll(stubCanvas);
cleanPages();

describe("the records of the views", () => {
  it("has one record for each view of the package, with the id of the view", () => {
    for (const view of TAB_IDS) {
      const record = SINK_RECORD_OF[view] as (typeof SINK_RECORD_OF)[typeof view] | undefined;
      expect(record, `the view ${view} has no component record`).toBeDefined();
      expect(record?.id).toBe(`sink.${view}`);
    }
    expect(RECORDS.map((record) => record.id)).toStrictEqual(TAB_IDS.map((view) => `sink.${view}`));
    expect(entry.SINK_RECORDS).toBe(SINK_RECORDS);
  });

  it("is a correct catalog for splay, and each record is a correct record", () => {
    expect(checkCatalog(RECORDS)).toMatchObject({ tag: "ok" });
    for (const record of RECORDS) expect(checkRecord(record), record.id).toMatchObject({ tag: "ok" });
    expect(list(RECORDS).map((record) => record.id).sort()).toStrictEqual(RECORDS.map((record) => record.id).sort());
    for (const record of RECORDS) expect(describeRecord(RECORDS, record.id)?.record.id).toBe(record.id);
  });

  it("passes validate for its preview and its fit fixtures, and names the field of each misfit fixture", () => {
    for (const record of RECORDS) {
      expect(validate(RECORDS, record.id, record.preview.props, record.preview.rows), `${record.id} preview`).toStrictEqual([]);
      expect(record.tests.fit.length, `${record.id} fit fixtures`).toBeGreaterThan(0);
      expect(record.tests.misfit.length, `${record.id} misfit fixtures`).toBeGreaterThan(0);
      expect(checkRecordTests(record), record.id).toStrictEqual([]);
      for (const misfit of record.tests.misfit) {
        const pointers = validate(RECORDS, record.id, misfit.props, misfit.rows).map((problem) => problem.pointer);
        expect(pointers, `${record.id} misfit ${misfit.field}`).toContain(misfit.field);
      }
    }
  });

  it("gives the problem at the wrong field for a prop of another view", () => {
    expect(validate(RECORDS, "sink.metrics", { logql: "{}" }).map((problem) => problem.pointer)).toStrictEqual(["/props/logql"]);
    expect(validate(RECORDS, "sink.profiles", {}, { rows: [] }).map((problem) => problem.pointer)).toStrictEqual(["/rows"]);
  });

  it("names a mount function that the module exports, and that the bundle exports", () => {
    const bundle = readFileSync(join(here, "..", "bundle.ts"), "utf8");
    for (const record of RECORDS) {
      expect(mounts, record.id).toHaveProperty(record.module.export);
      expect(typeof (mounts as Record<string, unknown>)[record.module.export], record.id).toBe("function");
      expect(bundle, `the bundle exports ${record.module.export}`).toContain(record.module.export);
      expect(record.module.href).toBe("/shared/otel-sink-ui/otel-sink-ui.js");
      expect(Object.keys(entry)).not.toContain(record.module.export);
    }
  });

  it("has a pick event with the same payload on each record", () => {
    for (const record of RECORDS) {
      expect(record.actions.map((action) => action.event)).toStrictEqual(["pick"]);
      expect(record.actions[0]?.payload).toStrictEqual(RECORDS[0]?.actions[0]?.payload);
    }
  });

  it("is found by the words of its view, and by no shape of data", () => {
    const first = (words: readonly string[]): string | undefined => rank(RECORDS, { words, place: "page" })[0]?.id;
    expect(first(["traceql"])).toBe("sink.traces");
    expect(first(["logs"])).toBe("sink.logs");
    expect(first(["promql"])).toBe("sink.metrics");
    expect(first(["flamegraph"])).toBe("sink.profiles");
    expect(first(["alerts"])).toBe("sink.alerts");
    expect(rank(RECORDS, { shapes: ["time-series"] })).toStrictEqual([]);
  });
});

/**
 * The type of the mount contract of splay (`Mount`, `MountInput` and `Mounted` of `@mark1russell7/splay/catalog`). Splay
 * 0.2.10 does not export these types yet, so this test keeps their shape. The next release of splay has them, and then
 * this test imports them. The mounts must fit it, with the query function of the host as the one added field.
 */
interface Mounted {
  update(rows: unknown, props?: unknown): void;
  destroy(): void;
}
interface MountInput {
  readonly props?: unknown;
  readonly rows?: unknown;
  readonly emit: (event: string, payload?: unknown) => void;
  readonly theme: "light" | "dark";
  readonly logger?: { warn(message: string, attributes: Readonly<Record<string, string>>): void } | undefined;
  readonly telemetry?: Parameters<typeof mounts.mountSinkLogs>[1]["telemetry"];
}
type Mount = (el: HTMLElement, input: MountInput) => Mounted;

/** The mounts, as the host of a page calls them: it adds its query function to the input of the contract. */
const asMount: { readonly [V in (typeof TAB_IDS)[number]]: Mount } = {
  logs: (el, input) => mounts.mountSinkLogs(el, { ...input, props: input.props as never, query: sampleQuery(NOW) }),
  traces: (el, input) => mounts.mountSinkTraces(el, { ...input, props: input.props as never, query: sampleQuery(NOW) }),
  metrics: (el, input) => mounts.mountSinkMetrics(el, { ...input, props: input.props as never, query: sampleQuery(NOW) }),
  profiles: (el, input) => mounts.mountSinkProfiles(el, { ...input, props: input.props as never, query: sampleQuery(NOW) }),
  alerts: (el, input) => mounts.mountSinkAlerts(el, { ...input, props: input.props as never, query: sampleQuery(NOW) }),
};

describe("the mount of each record", () => {
  let mounted: Mounted | undefined;
  afterEach(() => {
    mounted?.destroy();
    mounted = undefined;
  });

  for (const view of TAB_IDS) {
    it(`draws sink.${view} with its preview, and removes its nodes and its listeners when it is destroyed`, async () => {
      const record = SINK_RECORD_OF[view] as (typeof SINK_RECORD_OF)[typeof view] | undefined;
      expect(record, `the view ${view} has no component record`).toBeDefined();
      if (record === undefined) return;
      const element = document.createElement("div");
      document.body.append(element);
      const before = element.childNodes.length;
      const ledger = watchListeners();
      try {
        mounted = asMount[view](element, { props: record.preview.props, emit: () => undefined, theme: "dark" });
        await until(() => element.querySelector("[data-otel-sink-ui]"), "the view");
        await until(() => element.querySelector('[data-testid="sink-data-text"]'), "the text of the data");
        expect(element.querySelector("section")?.getAttribute("aria-label")).toBe((record.preview.props as { label: string }).label);
        mounted.update(undefined, {});
        expect(element.querySelector("section")?.getAttribute("aria-label")).toBe(entry.SINK_LABELS[view]);
        mounted.destroy();
        mounted = undefined;
        expect(element.childNodes.length).toBe(before);
        expect(element.innerHTML).toBe("");
        expect(ledger.open(element), "listeners that stay").toStrictEqual([]);
      } finally {
        ledger.stop();
      }
    });
  }
});
