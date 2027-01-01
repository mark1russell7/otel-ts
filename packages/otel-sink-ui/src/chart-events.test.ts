import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  chartEventParams,
  draftProblems,
  draftTags,
  fetchNoteWrite,
  kindColor,
  markPlaces,
  msOfNoteInput,
  noteInputOf,
  noteRequest,
  NOTE_KIND,
  readChartEvents,
  shownEvents,
  timeAt,
  type ChartEvent,
} from "./chart-events.ts";
import { sampleChartEvents } from "./sample.ts";

const NOW = Date.UTC(2026, 11, 21, 12);
const MINUTE = 60_000;
const RANGE = { fromMs: NOW - 60 * MINUTE, toMs: NOW };

const event = (kind: string, timeMs: number, timeEndMs: number | null = null): ChartEvent => ({
  id: null,
  kind,
  timeMs,
  timeEndMs,
  text: kind,
  tags: [kind],
  service: "api",
  url: null,
  traceId: null,
  login: null,
});

const runs = (name: string) => seedsFrom(process.env["SEED"], [seedOf(`otel-sink-ui: ${name}`)]);

describe("the events of the charts", () => {
  it("asks for the range, the service and the names of the chart", () => {
    expect(chartEventParams({ range: { fromMs: 10.4, toMs: 20.2 } })).toEqual({ since: 10, until: 21, limit: 500 });
    expect(chartEventParams({ range: RANGE, service: "api", names: ["deploy.*", "ci.run"] })).toMatchObject({ service: "api", name: "deploy.*,ci.run" });
    expect(chartEventParams({ range: RANGE, service: "" })).not.toHaveProperty("service");
  });

  it("decodes the answer of the sink", () => {
    const answer = {
      annotations: [
        { id: 3, kind: "note", timeMs: 5, timeEndMs: 9, text: "n", tags: ["note"], service: null, url: null, traceId: null, login: "ana" },
        { id: null, kind: "deploy", timeMs: 4, timeEndMs: 2, text: "d", tags: ["deploy"], service: "api", url: 7, traceId: "ab" },
        { kind: "bad" },
      ],
      kinds: [{ kind: "note", count: 1 }, { kind: "deploy", count: 1 }],
      truncated: true,
    };
    const read = readChartEvents(answer);
    expect(read?.events).toEqual([
      { id: 3, kind: "note", timeMs: 5, timeEndMs: 9, text: "n", tags: ["note"], service: null, url: null, traceId: null, login: "ana" },
      // An end before the start gives a mark.
      { id: null, kind: "deploy", timeMs: 4, timeEndMs: null, text: "d", tags: ["deploy"], service: "api", url: null, traceId: "ab", login: null },
    ]);
    expect(read?.kinds).toHaveLength(2);
    expect(read?.truncated).toBe(true);
    expect(readChartEvents([])).toBeUndefined();
    // The sink checks the scheme of each link (its function `safeUrl`): the decoder keeps the text of the link.
    expect(readChartEvents({ annotations: [{ kind: "ci", timeMs: 1, url: "https://ci.example.com/1" }] })?.events[0]?.url).toBe("https://ci.example.com/1");
    expect(readChartEvents({ annotations: [{ kind: "ci", timeMs: 1, url: 5 }] })?.events[0]?.url).toBeNull();
  });

  it("places a mark at its time and a region over its part of the range", () => {
    const places = markPlaces([event("a", NOW - 30 * MINUTE), event("b", NOW - 90 * MINUTE, NOW - 45 * MINUTE), event("c", NOW - 90 * MINUTE), event("d", NOW + MINUTE)], RANGE, 600);
    expect(places.map((p) => [p.event.kind, p.left, p.width])).toEqual([
      ["a", 300, 0],
      // The region starts before the range: its part in the range starts at the left edge.
      ["b", 0, 150],
    ]);
    expect(markPlaces([event("a", NOW)], RANGE, 0)).toEqual([]);
  });

  it("keeps each place in the plot, and the time at a mark is the time of the mark (property)", () => {
    const property = fc.property(
      fc.integer({ min: 1, max: 4000 }),
      fc.integer({ min: -120, max: 120 }),
      fc.option(fc.integer({ min: 1, max: 120 }), { nil: null }),
      (width, ago, length) => {
        const start = NOW + ago * MINUTE;
        const [place] = markPlaces([event("k", start, length === null ? null : start + length * MINUTE)], RANGE, width);
        if (place === undefined) return start > RANGE.toMs || (length === null ? start : start + length * MINUTE) < RANGE.fromMs;
        const inside = place.left >= 0 && place.width >= 0 && place.left <= width && place.left + place.width <= width + 1;
        const back = Math.abs(timeAt(RANGE, width, place.left) - Math.max(start, RANGE.fromMs)) <= 1;
        return inside && back;
      },
    );
    for (const seed of runs("mark places")) fc.assert(property, { seed, numRuns: 300 });
  });

  it("hides the events of the hidden kinds, and gives each kind one color", () => {
    const events = [event("a", NOW), event(NOTE_KIND, NOW), event("b", NOW)];
    expect(shownEvents(events, new Set(["a"])).map((e) => e.kind)).toEqual([NOTE_KIND, "b"]);
    expect(kindColor("deploy.site")).toBe(kindColor("deploy.site"));
    expect(kindColor(NOTE_KIND)).toBe("#ff9830");
    expect(kindColor("deploy.site")).not.toBe(kindColor(NOTE_KIND));
  });

  it("gives the requests of the annotations API of Grafana for a new note, a change and a delete", () => {
    const draft = { timeMs: 1000.4, text: " load test ", tags: "test, ops, test" };
    expect(noteRequest(null, draft)).toEqual({ method: "POST", path: "/api/annotations", body: { time: 1000, timeEnd: null, text: "load test", tags: ["test", "ops"] } });
    expect(noteRequest(7, { ...draft, timeEndMs: 2000 })).toEqual({ method: "PUT", path: "/api/annotations/7", body: { time: 1000, timeEnd: 2000, text: "load test", tags: ["test", "ops"] } });
    expect(noteRequest(7, null)).toEqual({ method: "DELETE", path: "/api/annotations/7" });
    expect(() => noteRequest(null, null)).toThrow();
    expect(draftTags(" a,,b , a")).toEqual(["a", "b"]);
    expect(draftProblems({ timeMs: 5, text: "x", tags: "" })).toEqual([]);
    expect(draftProblems({ timeMs: Number.NaN, timeEndMs: 4, text: " ", tags: "" })).toHaveLength(3);
  });

  it("sends a note with fetch, and rejects with the message of a refusal", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const send = (async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      return init?.method === "DELETE" ? new Response(JSON.stringify({ message: "Annotation not found" }), { status: 404 }) : new Response(JSON.stringify({ message: "Annotation added", id: 4 }));
    }) as typeof fetch;
    const write = fetchNoteWrite("http://127.0.0.1:4318/", send);
    expect(await write(noteRequest(null, { timeMs: 5, text: "x", tags: "" }))).toEqual({ message: "Annotation added", id: 4 });
    expect(calls[0]?.[0]).toBe("http://127.0.0.1:4318/api/annotations");
    expect(calls[0]?.[1]).toMatchObject({ method: "POST", headers: { "content-type": "application/json" } });
    await expect(write(noteRequest(4, null))).rejects.toThrow("Annotation not found");
    // The trace of the write goes to the sink.
    const traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
    await expect(write(noteRequest(4, null), { traceparent })).rejects.toThrow("Annotation not found");
    expect(calls.map(([, init]) => (init?.headers as Record<string, string>)["traceparent"])).toEqual([undefined, undefined, traceparent]);
  });

  it("joins the base of the sink and the path with one slash, with no regular expression", async () => {
    const urls: string[] = [];
    const send = (async (url: string) => {
      urls.push(url);
      return new Response("{}");
    }) as typeof fetch;
    const request = noteRequest(null, { timeMs: 5, text: "x", tags: "" });
    // A long run of slashes before another character made the old pattern /\/+$/ take a time of the square of the length.
    const long = `http://h/${"/".repeat(20_000)}x`;
    for (const base of ["http://127.0.0.1:4318", "http://127.0.0.1:4318///", "", "/", "/sink/", long]) await fetchNoteWrite(base, send)(request);
    expect(urls.slice(0, 5)).toEqual(["http://127.0.0.1:4318/api/annotations", "http://127.0.0.1:4318/api/annotations", "/api/annotations", "/api/annotations", "/sink/api/annotations"]);
    expect(urls[5]).toBe(`${long}/api/annotations`);
  });

  it("reads back the minute of each time that it writes in a date and time input, in the zone of the page (property)", () => {
    // These zones have no change of the clock, so each time on the wall is one instant.
    const property = fc.property(fc.integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2090, 0, 1) }), fc.constantFrom("utc", "Asia/Tokyo", "Asia/Kolkata"), (ms, zone) => msOfNoteInput(noteInputOf(ms, zone), zone) === Math.floor(ms / MINUTE) * MINUTE);
    for (const seed of runs("note input")) fc.assert(property, { seed, numRuns: 300 });
    expect(msOfNoteInput("", "utc")).toBeNaN();
    expect(msOfNoteInput("2026-02-30T10:00", "utc")).toBeNaN();
  });

  it("writes and reads the date and time input in the zone of the page, not in the zone of the browser", () => {
    expect(noteInputOf(NOW, "utc")).toBe("2026-12-21T12:00");
    expect(noteInputOf(NOW, "Europe/Berlin")).toBe("2026-12-21T13:00");
    expect(noteInputOf(NOW, "America/New_York")).toBe("2026-12-21T07:00");
    expect(msOfNoteInput("2026-12-21T13:00", "Europe/Berlin")).toBe(NOW);
    expect(msOfNoteInput("2026-12-21T07:00", "America/New_York")).toBe(NOW);
  });

  it("answers the route in the sample with the shape of the sink", () => {
    const read = readChartEvents(sampleChartEvents(NOW, { since: RANGE.fromMs, until: RANGE.toMs }));
    expect(read?.events.map((e) => e.kind)).toEqual(["alert.fired", NOTE_KIND, "restart.service", "ci.run", "deploy.site"]);
    expect(read?.events.find((e) => e.kind === "deploy.site")?.timeEndMs).toBe(NOW - 50 * MINUTE);
    expect(readChartEvents(sampleChartEvents(NOW, { since: RANGE.fromMs, until: RANGE.toMs, service: "api" }))?.events.map((e) => e.kind)).toEqual(["alert.fired", NOTE_KIND]);
  });
});
