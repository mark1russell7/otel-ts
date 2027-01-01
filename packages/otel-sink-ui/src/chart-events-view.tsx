/**
 * The events on each time chart (annotations). Above a chart, a bar shows the kinds of the events of its range with
 * their counts: a click on a kind hides or shows its events on this chart only. On the chart, each event is a mark at
 * its time or a region from its time to its end. A click on a mark opens its card: the kind, the time, the text, the
 * link and the trace. A person adds a note with Ctrl+click (or Cmd+click) on the chart, or with the button "Add note",
 * and changes or deletes a note from its card. The page gives the settings with `ChartEventsContext`. With no
 * settings, a chart shows no events.
 */
import type { GrafanaTheme2 } from "@grafana/data";
import { Button, Input } from "@grafana/ui";
import type { Context as TraceContext } from "@opentelemetry/api";
import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type Context, type CSSProperties, type MouseEvent, type ReactNode, type RefObject } from "react";
import {
  chartEventParams,
  draftProblems,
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
  type ChartEvents,
  type NoteDraft,
  type NoteWrite,
} from "./chart-events.ts";
import { problemOf, type SinkQuery, type TimeRange } from "./model.ts";
import { instantText } from "./range.ts";
import { colorsOf, useLoad, ZoneContext } from "./shared.ts";
import { BROWSER_ZONE, type ZoneChoice } from "./time-zone.ts";

/** The settings of the events of the charts, from the page */
export interface ChartEventSettings {
  readonly query: SinkQuery;
  readonly service: string;
  /** A new number loads the events again */
  readonly reload: number;
  /** The patterns of the event names that the charts ask for. The default is each name. */
  readonly names?: readonly string[] | undefined;
  /** The function that sends a change of a note. With no function, a person cannot add, change or delete a note. */
  readonly write?: NoteWrite | undefined;
  /** This function opens a trace, for the button "Open trace" of an event with a trace */
  readonly onTrace?: ((traceId: string) => void) | undefined;
  /** This function gives the parent of the span of each draw of the events. The default is the active context. */
  readonly from?: (() => TraceContext) | undefined;
}

/** The context that gives the charts the settings of the page. With no settings, a chart shows no events. */
export const ChartEventsContext: Context<ChartEventSettings | undefined> = createContext<ChartEventSettings | undefined>(undefined);

interface ChartProps {
  readonly range: TimeRange;
  readonly theme: GrafanaTheme2;
  /** True keeps the bar of the kinds in one row of `EVENT_BAR_PX`, and the card over the plot, for a panel with a fixed height */
  readonly compact?: boolean | undefined;
  /** The chart: an element with the plot of `PLOT_SELECTOR` in it */
  readonly children: ReactNode;
}

/** The height of the bar of the kinds with its gap, in pixels, for a chart with `compact` */
export const EVENT_BAR_PX = 28;

/** The plot of a chart: the plot of uPlot, or the element of an SVG chart over the full time range */
const PLOT_SELECTOR = ".u-over, [data-time-plot]";

/** A chart with its events: the bar of the kinds, the marks and regions on the plot, the card of an event and the note form */
export const EventsOnChart = ({ range, theme, compact, children }: ChartProps): ReactNode => {
  const settings = useContext(ChartEventsContext);
  if (settings === undefined) return children;
  return (
    <EventLayer settings={settings} range={range} theme={theme} compact={compact}>
      {children}
    </EventLayer>
  );
};

/** The box of the plot in the box of the chart, in pixels */
interface PlotBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const NO_BOX: PlotBox = { left: 0, top: 0, width: 0, height: 0 };

/** The least change of a side of the plot that moves the marks, in pixels */
const LEAST_MOVE_PX = 0.5;

/**
 * This function tells if two boxes are at one place. Each render measures the plot, so a new box at each measurement
 * is an endless loop of renders. A part of a pixel, and a side with no number, are thus no change.
 */
const samePlace = (a: PlotBox, b: PlotBox): boolean =>
  !(["left", "top", "width", "height"] as const).some((side) => Math.abs(a[side] - b[side]) >= LEAST_MOVE_PX);

/** This hook gives the box of the plot in an element, and follows its changes. */
const usePlotBox = (): [RefObject<HTMLDivElement | null>, PlotBox] => {
  const ref = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState<PlotBox>(NO_BOX);
  const measure = useCallback((): void => {
    const element = ref.current;
    if (element === null) return;
    const plot = element.querySelector(PLOT_SELECTOR);
    if (plot === null) return setBox((old) => (old === NO_BOX ? old : NO_BOX));
    const outer = element.getBoundingClientRect();
    const inner = plot.getBoundingClientRect();
    const next = { left: inner.left - outer.left, top: inner.top - outer.top, width: inner.width, height: inner.height };
    setBox((old) => (samePlace(old, next) ? old : next));
  }, []);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return undefined;
    const sizes = new ResizeObserver(measure);
    sizes.observe(element);
    // A chart with a legend draws its plot after the legend has its size. Then only the chart renders, and not this
    // layer. So the layer watches for a new plot, and for the size of the plot.
    let plot: Element | null = null;
    const follow = (): void => {
      const next = element.querySelector(PLOT_SELECTOR);
      if (next !== plot) {
        if (plot !== null) sizes.unobserve(plot);
        if (next !== null) sizes.observe(next);
        plot = next;
      }
      measure();
    };
    const parts = new MutationObserver(follow);
    parts.observe(element, { childList: true, subtree: true });
    follow();
    return () => {
      sizes.disconnect();
      parts.disconnect();
    };
  }, [measure]);
  // New data can move the plot in a chart of the same size, so each render measures the plot, and again one frame later.
  useLayoutEffect(() => {
    measure();
    const frame = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(frame);
  });
  return [ref, box];
};

/**
 * This function gives the box on the screen of the plot under a click, or undefined for a click beside a plot. In an SVG
 * chart, the cells are over the plot, so the place of the click decides.
 */
const plotUnder = (event: MouseEvent<HTMLDivElement>): DOMRect | undefined => {
  const target = event.target as Element;
  const own = target.closest(PLOT_SELECTOR);
  if (own !== null) return own.getBoundingClientRect();
  const rect = target.closest("svg")?.querySelector("[data-time-plot]")?.getBoundingClientRect();
  return rect !== undefined && event.clientX >= rect.left && event.clientX <= rect.right ? rect : undefined;
};

/** The text of the time of an event in a zone: the time of a mark, or the start and the end of a region */
const eventTimeText = (event: ChartEvent, zone: ZoneChoice): string =>
  event.timeEndMs === null ? instantText(event.timeMs, zone) : `${instantText(event.timeMs, zone)} – ${instantText(event.timeEndMs, zone)}`;

/** The label of the mark of an event, for a screen reader and for the tooltip of the browser. The times are in `zone`. */
export const markLabel = (event: ChartEvent, zone: ZoneChoice = BROWSER_ZONE): string => `${event.kind}, ${eventTimeText(event, zone)}: ${event.text}`;

/** The style of the bar of the kinds in one row: a long row scrolls */
const ONE_ROW: CSSProperties = { height: EVENT_BAR_PX - 4, overflowX: "auto", whiteSpace: "nowrap" };

/** The events of one read, with the service, the names and the range of the read */
interface SourcedEvents {
  readonly source: string;
  readonly range: TimeRange;
  readonly events: ChartEvents;
}

/** The largest move of a range that is the same view, as a part of its width */
const SAME_VIEW = 0.1;

/**
 * This function tells if a range is the range of a read after a refresh or in the live mode: the same width, and a small
 * move. The counts of the read are then no facts about another range.
 */
const sameView = (read: TimeRange, range: TimeRange): boolean => {
  const width = range.toMs - range.fromMs;
  return read.toMs - read.fromMs === width && Math.abs(range.toMs - read.toMs) <= width * SAME_VIEW;
};

interface LayerProps extends ChartProps {
  readonly settings: ChartEventSettings;
}

const EventLayer = ({ settings, range, theme, compact, children }: LayerProps): ReactNode => {
  const zone = useContext(ZoneContext);
  const { query, service, reload, names, write, onTrace } = settings;
  const [version, setVersion] = useState(0);
  const source = JSON.stringify([service, names]);
  const load = useLoad(async (): Promise<SourcedEvents> => {
    const answer = readChartEvents(await query("chart-events", chartEventParams({ range, service, names })));
    if (answer === undefined) throw new Error("The answer of the sink has no events.");
    return { source, range, events: answer };
  }, [query, range.fromMs, range.toMs, service, names?.join(","), reload, version], "chart events", settings.from);
  // The filter of the kinds belongs to this chart only.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<ChartEvent | undefined>(undefined);
  const [draft, setDraft] = useState<(NoteDraft & { readonly id: number | null }) | undefined>(undefined);
  const [ref, box] = usePlotBox();
  const c = colorsOf(theme);
  // The last events of the same service, names and view stay while the next ones load, so the marks do not blink at a
  // refresh. A new range shows that it loads, because the counts of the old range say nothing about it.
  // Each answer has its source, because the first render of a new service still has the answer of the old one.
  const kept = useRef<SourcedEvents | undefined>(undefined);
  if (load.state === "done") kept.current = load.data;
  const data = load.state !== "failed" && kept.current?.source === source && sameView(kept.current.range, range) ? kept.current.events : undefined;
  const places = data === undefined ? [] : markPlaces(shownEvents(data.events, hidden), range, box.width);
  const toggle = (kind: string): void => {
    const next = new Set(hidden);
    if (!next.delete(kind)) next.add(kind);
    setHidden(next);
    if (open?.kind === kind) setOpen(undefined);
  };
  const startNote = (timeMs: number): void => {
    setOpen(undefined);
    setDraft({ id: null, timeMs, text: "", tags: "" });
  };
  // Ctrl+click (or Cmd+click) on the plot adds a note at that time. It must not reach the click of the chart, for
  // example the click on a bar of the log volume, which sets the range.
  const onClickCapture = (event: MouseEvent<HTMLDivElement>): void => {
    if (write === undefined || !(event.ctrlKey || event.metaKey)) return;
    const rect = plotUnder(event);
    if (rect === undefined) return;
    event.stopPropagation();
    event.preventDefault();
    startNote(timeAt(range, rect.width, event.clientX - rect.left));
  };
  const small: CSSProperties = { fontSize: theme.typography.bodySmall.fontSize };
  return (
    <div data-testid="chart-events" style={{ display: "grid", gap: 4 }}>
      <div role="group" aria-label="Events of the chart" style={{ display: "flex", gap: 6, alignItems: "center", ...small, ...(compact === true ? ONE_ROW : { flexWrap: "wrap" }) }}>
        <span style={{ color: c.muted }}>Events:</span>
        {load.state === "loading" && data === undefined ? <span style={{ color: c.muted }}>loading…</span> : null}
        {load.state === "failed" ? (
          <span data-testid="chart-events-problem" style={{ color: c.muted }}>
            none ({load.problem})
          </span>
        ) : null}
        {data !== undefined && data.kinds.length === 0 ? <span style={{ color: c.muted }}>none in this range</span> : null}
        {data?.kinds.map(({ kind, count }) => {
          const shown = !hidden.has(kind);
          return (
            <button
              key={kind}
              type="button"
              data-kind={kind}
              aria-pressed={shown}
              title={shown ? `Hide the events ${kind} on this chart` : `Show the events ${kind} on this chart`}
              onClick={() => toggle(kind)}
              style={{
                display: "inline-flex",
                gap: 4,
                alignItems: "center",
                padding: "1px 6px",
                border: `1px solid ${c.border}`,
                borderRadius: 2,
                background: "none",
                color: shown ? c.text : c.muted,
                textDecoration: shown ? "none" : "line-through",
                cursor: "pointer",
              }}
            >
              <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: kind === NOTE_KIND ? 0 : 4, background: kindColor(kind), opacity: shown ? 1 : 0.4 }} />
              {kind} ({count})
            </button>
          );
        })}
        {data?.truncated === true ? <span style={{ color: c.muted }}>(the newest {data.events.length})</span> : null}
        {write === undefined ? null : (
          <Button size="sm" variant="secondary" fill="outline" icon="comment-alt" tooltip="Or Ctrl+click the chart at a time" onClick={() => startNote(Math.round(range.toMs))}>
            Add note
          </Button>
        )}
      </div>
      {draft === undefined || write === undefined ? null : (
        <NoteForm
          draft={draft}
          theme={theme}
          onCancel={() => setDraft(undefined)}
          onSave={async (next) => {
            await write(noteRequest(draft.id, next));
            setDraft(undefined);
            setVersion((n) => n + 1);
          }}
        />
      )}
      <div ref={ref} onClickCapture={onClickCapture} style={{ position: "relative" }}>
        {children}
        {box.width > 0 ? (
          <div data-testid="chart-marks" style={{ position: "absolute", left: box.left, top: box.top, width: box.width, height: box.height, pointerEvents: "none" }}>
            {places.map(({ event, left, width }, i) => {
              const color = kindColor(event.kind);
              const label = markLabel(event, zone);
              return (
                <div key={`${event.kind}-${event.timeMs}-${String(i)}`}>
                  <div
                    aria-hidden="true"
                    data-region={width > 0 ? event.kind : undefined}
                    style={{
                      position: "absolute",
                      left,
                      top: 0,
                      bottom: 0,
                      width: Math.max(width, 1),
                      background: width > 0 ? `${color}22` : "none",
                      borderLeft: `1px dashed ${color}`,
                      borderRight: width > 0 ? `1px dashed ${color}` : "none",
                    }}
                  />
                  <button
                    type="button"
                    data-mark={event.kind}
                    aria-label={label}
                    title={label}
                    aria-expanded={open === event}
                    onClick={() => setOpen(open === event ? undefined : event)}
                    style={{
                      position: "absolute",
                      // A mark at the right edge stays in the box of the chart, so the page gets no wider.
                      left: Math.min(left - 5, box.width - 10),
                      bottom: -6,
                      width: 10,
                      height: 10,
                      padding: 0,
                      border: "none",
                      borderRadius: event.kind === NOTE_KIND ? 0 : 5,
                      background: color,
                      cursor: "pointer",
                      pointerEvents: "auto",
                    }}
                  />
                </div>
              );
            })}
          </div>
        ) : null}
        {open === undefined ? null : (
          <EventCard
            event={open}
            theme={theme}
            left={box.left + Math.min(Math.max(markPlaces([open], range, box.width)[0]?.left ?? 0, 0), Math.max(box.width - 280, 0))}
            top={compact === true ? box.top : box.top + box.height + 8}
            onClose={() => setOpen(undefined)}
            onTrace={onTrace}
            onEdit={
              write === undefined || open.id === null
                ? undefined
                : () => {
                    setDraft({ id: open.id, timeMs: open.timeMs, timeEndMs: open.timeEndMs ?? undefined, text: open.text, tags: open.tags.filter((tag) => tag !== NOTE_KIND).join(", ") });
                    setOpen(undefined);
                  }
            }
            onDelete={
              write === undefined || open.id === null
                ? undefined
                : async () => {
                    await write(noteRequest(open.id, null));
                    setOpen(undefined);
                    setVersion((n) => n + 1);
                  }
            }
          />
        )}
      </div>
    </div>
  );
};

interface CardProps {
  readonly event: ChartEvent;
  readonly theme: GrafanaTheme2;
  readonly left: number;
  readonly top: number;
  readonly onClose: () => void;
  readonly onTrace: ((traceId: string) => void) | undefined;
  readonly onEdit: (() => void) | undefined;
  readonly onDelete: (() => Promise<void>) | undefined;
}

/** The card of one event: the kind, the time, the text, the service, the tags, the link, the trace and the note buttons */
const EventCard = ({ event, theme, left, top, onClose, onTrace, onEdit, onDelete }: CardProps): ReactNode => {
  const zone = useContext(ZoneContext);
  const c = colorsOf(theme);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const tags = event.tags.filter((tag) => tag !== event.kind);
  return (
    <div
      role="dialog"
      aria-label={`Event ${event.kind}`}
      data-testid="event-card"
      onKeyDown={(e) => (e.key === "Escape" ? onClose() : undefined)}
      style={{
        position: "absolute",
        left,
        top,
        zIndex: 2,
        width: 280,
        maxWidth: "100%",
        display: "grid",
        gap: 4,
        padding: "8px 10px",
        border: `1px solid ${c.border}`,
        borderLeft: `3px solid ${kindColor(event.kind)}`,
        borderRadius: 2,
        background: c.canvas,
        boxShadow: theme.shadows.z2,
        fontSize: theme.typography.bodySmall.fontSize,
      }}
    >
      <strong style={{ overflowWrap: "anywhere" }}>{event.kind}</strong>
      <span style={{ color: c.muted }}>{eventTimeText(event, zone)}</span>
      <span style={{ overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>{event.text}</span>
      {event.service === null ? null : <span style={{ color: c.muted }}>service: {event.service}</span>}
      {event.login === null ? null : <span style={{ color: c.muted }}>by {event.login}</span>}
      {tags.length === 0 ? null : <span style={{ color: c.muted, overflowWrap: "anywhere" }}>tags: {tags.join(", ")}</span>}
      <span style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {event.url === null ? null : (
          <a href={event.url} target="_blank" rel="noopener noreferrer" style={{ color: c.link }}>
            Open link
          </a>
        )}
        {event.traceId === null || onTrace === undefined ? null : (
          <Button size="sm" variant="secondary" fill="text" onClick={() => onTrace(event.traceId ?? "")}>
            Open trace
          </Button>
        )}
        {onEdit === undefined ? null : (
          <Button size="sm" variant="secondary" fill="text" onClick={onEdit}>
            Edit
          </Button>
        )}
        {onDelete === undefined ? null : (
          <Button size="sm" variant="destructive" fill="text" onClick={() => onDelete().catch((error: unknown) => setProblem(problemOf(error)))}>
            Delete
          </Button>
        )}
        <Button size="sm" variant="secondary" fill="text" onClick={onClose}>
          Close
        </Button>
      </span>
      {problem === undefined ? null : (
        <span role="alert" style={{ color: theme.visualization.getColorByName("red") }}>
          {problem}
        </span>
      )}
    </div>
  );
};

interface FormProps {
  readonly draft: NoteDraft & { readonly id: number | null };
  readonly theme: GrafanaTheme2;
  readonly onCancel: () => void;
  readonly onSave: (draft: NoteDraft) => Promise<void>;
}

/** The form of a new note or of a change of a note: the start, an optional end, the text and the tags */
const NoteForm = ({ draft, theme, onCancel, onSave }: FormProps): ReactNode => {
  // The inputs show and read the times in the zone of the page, as the charts and the range controls do.
  const zone = useContext(ZoneContext);
  const inputOf = (ms: number): string => noteInputOf(ms, zone);
  const [start, setStart] = useState(inputOf(draft.timeMs));
  const [end, setEnd] = useState(draft.timeEndMs === undefined ? "" : inputOf(draft.timeEndMs));
  const [text, setText] = useState(draft.text);
  const [tags, setTags] = useState(draft.tags);
  const [problems, setProblems] = useState<readonly string[]>([]);
  const [saving, setSaving] = useState(false);
  const c = colorsOf(theme);
  // The input has whole minutes. A start that the person did not change keeps its exact time.
  const next = (): NoteDraft => ({
    timeMs: start === inputOf(draft.timeMs) ? draft.timeMs : msOfNoteInput(start, zone),
    timeEndMs: end === "" ? undefined : draft.timeEndMs !== undefined && end === inputOf(draft.timeEndMs) ? draft.timeEndMs : msOfNoteInput(end, zone),
    text,
    tags,
  });
  const field: CSSProperties = { display: "grid", gap: 2, minWidth: 0 };
  return (
    <form
      aria-label={draft.id === null ? "New note" : "Change the note"}
      data-testid="note-form"
      style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "end", padding: 8, border: `1px solid ${c.border}`, borderRadius: 2, fontSize: theme.typography.bodySmall.fontSize }}
      onSubmit={(event) => {
        event.preventDefault();
        const note = next();
        const found = draftProblems(note);
        setProblems(found);
        if (found.length > 0) return;
        setSaving(true);
        onSave(note).then(
          () => setSaving(false),
          (error: unknown) => {
            setSaving(false);
            setProblems([problemOf(error)]);
          },
        );
      }}
    >
      <label style={field}>
        Start
        <Input type="datetime-local" aria-label="Start" value={start} onChange={(e) => setStart(e.currentTarget.value)} />
      </label>
      <label style={field}>
        End (for a region)
        <Input type="datetime-local" aria-label="End" value={end} onChange={(e) => setEnd(e.currentTarget.value)} />
      </label>
      <label style={{ ...field, flex: "2 1 200px" }}>
        Text
        <Input aria-label="Text" value={text} autoFocus onChange={(e) => setText(e.currentTarget.value)} />
      </label>
      <label style={{ ...field, flex: "1 1 120px" }}>
        Tags
        <Input aria-label="Tags" placeholder="deploy, test" value={tags} onChange={(e) => setTags(e.currentTarget.value)} />
      </label>
      <Button size="sm" type="submit" disabled={saving}>
        {draft.id === null ? "Add" : "Save"}
      </Button>
      <Button size="sm" variant="secondary" type="button" onClick={onCancel}>
        Cancel
      </Button>
      {problems.length === 0 ? null : (
        <span role="alert" style={{ flexBasis: "100%", color: theme.visualization.getColorByName("red") }}>
          {problems.join(" ")}
        </span>
      )}
    </form>
  );
};
