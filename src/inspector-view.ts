/**
 * The entry `@mark1russell7/otel-ts/inspector-view`: the panel of the context inspector, as a custom element with no
 * framework.
 *
 * The panel shows an inspection of the entry `/inspector`, live: the active trace and span, each context key with
 * its value and source, the baggage, and the last spans and log records. A key with no value shows as missing, and
 * the head of the panel gives the count of the missing keys.
 *
 * - `mountContextInspector()` adds a closed panel to the page and opens or closes it with a key press (default
 *   Alt+Shift+C). While the panel is open, it reads the context again each second.
 * - `ContextInspectorElement` is the element. Set `read` to a function that gives an inspection, or set `inspection`.
 *
 * The import registers nothing. Colors follow the `color-scheme` of the page, with `light-dark()`. A page sets the
 * custom properties `--otel-inspector-*` to use its own colors.
 *
 * @packageDocumentation
 */
import { readContext, type ContextInspection, type ReadContextOptions } from "./inspector.js";

/** The default name of the element */
export const CONTEXT_INSPECTOR_TAG = "otel-context-inspector";

/** The default refresh time of an open panel, in milliseconds */
export const DEFAULT_INSPECTOR_REFRESH_MS = 1000;

const STYLE = `
:host {
  --_bg: var(--otel-inspector-bg, light-dark(#ffffff, #16181d));
  --_ink: var(--otel-inspector-ink, light-dark(#1b1d24, #e8e9ee));
  --_muted: var(--otel-inspector-muted, light-dark(#5b5f6b, #a3a7b3));
  --_rule: var(--otel-inspector-rule, light-dark(#d9dbe1, #343843));
  --_bad: var(--otel-inspector-bad, light-dark(#b3261e, #ff8a85));
  --_good: var(--otel-inspector-good, light-dark(#1b6e3a, #7ad69a));
  --_focus: var(--otel-inspector-focus, light-dark(#2346c4, #93abff));
  --_mono: var(--otel-inspector-mono, ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace);
  display: block;
  font: 13px/1.4 system-ui, sans-serif;
  color: var(--_ink);
}
:host([hidden]) { display: none; }
.box {
  background: var(--_bg); border: 1px solid var(--_rule); border-radius: 8px;
  box-shadow: 0 6px 24px rgb(0 0 0 / 0.18);
  max-height: min(80vh, 640px); overflow: auto; padding: 10px 12px; display: grid; gap: 10px;
}
.head { display: flex; align-items: center; gap: 8px; }
.head h2 { margin: 0; font-size: 14px; font-weight: 650; flex: 1; }
.count { font-size: 12px; font-weight: 600; padding: 2px 8px; border-radius: 999px; border: 1px solid currentColor; }
.count[data-missing="0"] { color: var(--_good); }
.count:not([data-missing="0"]) { color: var(--_bad); }
button { font: inherit; min-height: 32px; min-width: 32px; border-radius: 6px; border: 1px solid var(--_rule); background: transparent; color: var(--_ink); cursor: pointer; }
button:focus-visible { outline: 2px solid var(--_focus); outline-offset: 2px; }
h3 { margin: 0 0 4px; font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--_muted); }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: start; padding: 3px 6px 3px 0; vertical-align: top; border-top: 1px solid var(--_rule); }
th { font-weight: 600; color: var(--_muted); font-size: 12px; border-top: none; }
td.v, .id { font-family: var(--_mono); font-size: 12px; overflow-wrap: anywhere; }
tr[data-state="missing"] td.k, tr[data-state="missing"] td.v { color: var(--_bad); font-weight: 600; }
tr[data-state="absent"] td { color: var(--_muted); }
.conflict { color: var(--_bad); display: block; }
.empty { margin: 0; color: var(--_muted); }
ol { margin: 0; padding-inline-start: 18px; display: grid; gap: 2px; }
li .error { color: var(--_bad); }
`;

/** The base class: `HTMLElement` in a browser, a stand-in in Node.js, so that an import on a server does not throw */
const ElementBase: typeof HTMLElement = (globalThis as { HTMLElement?: typeof HTMLElement }).HTMLElement ?? (class {} as unknown as typeof HTMLElement);

function make<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function clock(ms: number): string {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(11, 23);
}

/** The element of the context inspector. Set `read` for a live panel, or `inspection` for a fixed one. */
export class ContextInspectorElement extends ElementBase {
  #read: (() => ContextInspection) | undefined;
  #inspection: ContextInspection | undefined;
  #error = "";
  #timer: ReturnType<typeof setInterval> | undefined;
  readonly #root: ShadowRoot;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: "open" });
  }

  /** The function that gives the inspection. An open and connected panel calls it each `refresh-ms` milliseconds. */
  get read(): (() => ContextInspection) | undefined {
    return this.#read;
  }

  set read(read: (() => ContextInspection) | undefined) {
    this.#read = read;
    this.refresh();
    this.#schedule();
  }

  /** The inspection that the panel shows */
  get inspection(): ContextInspection | undefined {
    return this.#inspection;
  }

  set inspection(inspection: ContextInspection | undefined) {
    this.#inspection = inspection;
    this.#error = "";
    this.#render();
  }

  /** Read the context again now. An error of the read shows in the panel and does not throw. */
  refresh(): void {
    const read = this.#read;
    if (!read) return this.#render();
    try {
      this.#inspection = read();
      this.#error = "";
    } catch (error) {
      this.#error = error instanceof Error ? error.message : String(error);
    }
    this.#render();
  }

  connectedCallback(): void {
    if (!this.hasAttribute("role")) this.setAttribute("role", "region");
    if (!this.hasAttribute("aria-label")) this.setAttribute("aria-label", "Context inspector");
    this.refresh();
    this.#schedule();
  }

  disconnectedCallback(): void {
    this.#stop();
  }

  static get observedAttributes(): string[] {
    return ["hidden", "refresh-ms"];
  }

  attributeChangedCallback(): void {
    if (!this.hidden) this.refresh();
    this.#schedule();
  }

  #stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  // A hidden panel does no read. An open panel reads at each tick.
  #schedule(): void {
    this.#stop();
    if (!this.#read || this.hidden || !this.isConnected) return;
    const ms = Number(this.getAttribute("refresh-ms") ?? DEFAULT_INSPECTOR_REFRESH_MS);
    if (!(ms > 0)) return;
    this.#timer = setInterval(() => this.refresh(), ms);
  }

  #render(): void {
    const root = this.#root;
    const scroll = root.querySelector(".box")?.scrollTop ?? 0;
    root.replaceChildren(make("style", { textContent: STYLE }));
    const box = make("div", { className: "box" });
    box.setAttribute("part", "box");
    const view = this.#inspection;
    const missing = view?.missing.length ?? 0;

    const count = make("span", { className: "count", textContent: !view ? "No read" : missing === 0 ? "No missing key" : `${missing} missing` });
    count.dataset["missing"] = String(missing);
    const close = make("button", { type: "button", textContent: "×", title: "Close the inspector" });
    close.setAttribute("aria-label", "Close the inspector");
    close.dataset["action"] = "close";
    close.addEventListener("click", () => {
      this.hidden = true;
      this.dispatchEvent(new CustomEvent("otel-inspector-close", { bubbles: true, composed: true }));
    });
    box.append(make("div", { className: "head" }, make("h2", { textContent: "Context" }), count, close));

    if (this.#error) box.append(make("p", { className: "empty", textContent: `The read failed: ${this.#error}` }));
    if (view) {
      const traceSection = make("section", {}, make("h3", { textContent: "Active trace" }));
      traceSection.dataset["part"] = "trace";
      if (view.trace) {
        const table = make("table");
        for (const [label, value] of [
          ["Trace", view.trace.traceId],
          ["Span", view.trace.spanId],
          ["Sampled", view.trace.sampled ? "yes" : "no"],
        ] as const) {
          table.append(make("tr", {}, make("th", { scope: "row", textContent: label }), make("td", { className: "v", textContent: value })));
        }
        traceSection.append(table);
      } else traceSection.append(make("p", { className: "empty", textContent: "No active span" }));
      box.append(traceSection);

      const keys = make("section", {}, make("h3", { textContent: "Context keys" }));
      keys.dataset["part"] = "keys";
      const table = make("table", {}, make("tr", {}, make("th", { textContent: "Key" }), make("th", { textContent: "Value" }), make("th", { textContent: "Source" })));
      for (const key of view.keys) {
        const value = make("td", { className: "v", textContent: key.state === "set" ? (key.value ?? "") : key.state === "missing" ? "missing" : "not set" });
        for (const other of key.conflicts) value.append(make("span", { className: "conflict", textContent: `${other.source}: ${other.value}` }));
        const row = make("tr", {}, make("td", { className: "k v", textContent: key.key }), value, make("td", { textContent: key.source ?? "" }));
        row.dataset["key"] = key.key;
        row.dataset["state"] = key.state;
        table.append(row);
      }
      keys.append(view.keys.length > 0 ? table : make("p", { className: "empty", textContent: "No context key" }));
      box.append(keys);

      const baggage = make("section", {}, make("h3", { textContent: "Baggage" }));
      baggage.dataset["part"] = "baggage";
      if (view.baggage.length === 0) baggage.append(make("p", { className: "empty", textContent: "No baggage" }));
      else {
        const list = make("table");
        for (const entry of view.baggage) list.append(make("tr", {}, make("td", { className: "v", textContent: entry.key }), make("td", { className: "v", textContent: entry.value }), make("td", { textContent: entry.defined ? "" : "not a defined key" })));
        baggage.append(list);
      }
      box.append(baggage);

      const spans = make("section", {}, make("h3", { textContent: "Last spans" }));
      spans.dataset["part"] = "spans";
      if (view.spans.length === 0) spans.append(make("p", { className: "empty", textContent: "No span" }));
      else {
        const list = make("ol");
        for (const span of view.spans) {
          const item = make("li", {}, `${clock(span.startMs)} `, make("strong", { textContent: span.name }), " ", make("span", { className: "id", textContent: `${span.traceId}/${span.spanId}` }));
          if (span.durationMs !== undefined) item.append(` ${Math.round(span.durationMs)} ms`);
          if (span.error) item.append(" ", make("span", { className: "error", textContent: "error" }));
          list.append(item);
        }
        spans.append(list);
      }
      box.append(spans);

      const logs = make("section", {}, make("h3", { textContent: "Last log records" }));
      logs.dataset["part"] = "logs";
      if (view.logs.length === 0) logs.append(make("p", { className: "empty", textContent: "No log record" }));
      else {
        const list = make("ol");
        for (const log of view.logs) {
          const item = make("li", {}, `${clock(log.timeMs)} `);
          if (log.severity) item.append(make("strong", { textContent: log.severity }), " ");
          item.append(log.body.slice(0, 300));
          item.append(" ", make("span", { className: "id", textContent: log.traceId ? `${log.traceId}/${log.spanId ?? ""}` : "no trace" }));
          list.append(item);
        }
        logs.append(list);
      }
      box.append(logs);
    }
    root.append(box);
    box.scrollTop = scroll;
  }
}

/** Register the element with the name `tag` (default `CONTEXT_INSPECTOR_TAG`). A second call does nothing. */
export function defineContextInspector(tag = CONTEXT_INSPECTOR_TAG): void {
  if (!customElements.get(tag)) customElements.define(tag, ContextInspectorElement);
}

/** A key press, as the `key` of a `KeyboardEvent` and its modifiers */
export interface InspectorKey {
  readonly key: string;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
}

/** The default key press that opens and closes the panel: Alt+Shift+C */
export const DEFAULT_INSPECTOR_KEY: InspectorKey = { key: "c", altKey: true, shiftKey: true };

/** The options of `mountContextInspector()` */
export interface MountContextInspectorOptions extends ReadContextOptions {
  /** The function that gives the inspection. Default: `readContext()` with the other options. */
  readonly read?: () => ContextInspection;
  /** The key press that opens and closes the panel. `null` adds no key listener. Default: `DEFAULT_INSPECTOR_KEY`. */
  readonly key?: InspectorKey | null;
  /** The parent of the panel. Default: `document.body`. */
  readonly parent?: Element;
  /** The refresh time of an open panel, in milliseconds. Default: `DEFAULT_INSPECTOR_REFRESH_MS`. */
  readonly refreshMs?: number;
  /** Open the panel at once. Default: false. */
  readonly open?: boolean;
}

/** The handle of a mounted panel */
export interface ContextInspectorHandle {
  readonly element: ContextInspectorElement;
  open(): void;
  close(): void;
  toggle(): void;
  /** Remove the panel and the key listener */
  dispose(): void;
}

/** True when the event is the key press */
export function isInspectorKey(event: InspectorKey, key: InspectorKey): boolean {
  return (
    event.key.toLowerCase() === key.key.toLowerCase() &&
    Boolean(event.altKey) === Boolean(key.altKey) &&
    Boolean(event.shiftKey) === Boolean(key.shiftKey) &&
    Boolean(event.ctrlKey) === Boolean(key.ctrlKey) &&
    Boolean(event.metaKey) === Boolean(key.metaKey)
  );
}

/**
 * Add a closed panel at the bottom right of the page, and a key listener that opens and closes it. With Alt held,
 * some keyboards give another `key` (for example "Ç" on a Mac), so the listener also compares `code` ("KeyC").
 */
export function mountContextInspector(options: MountContextInspectorOptions = {}): ContextInspectorHandle {
  defineContextInspector();
  const element = document.createElement(CONTEXT_INSPECTOR_TAG) as ContextInspectorElement;
  element.hidden = options.open !== true;
  element.setAttribute("refresh-ms", String(options.refreshMs ?? DEFAULT_INSPECTOR_REFRESH_MS));
  Object.assign(element.style, { position: "fixed", insetInlineEnd: "12px", insetBlockEnd: "12px", width: "min(560px, calc(100vw - 24px))", zIndex: "2147483000" });
  (options.parent ?? document.body).append(element);
  element.read = options.read ?? (() => readContext(options));
  const key = options.key === undefined ? DEFAULT_INSPECTOR_KEY : options.key;
  const onKey = (event: KeyboardEvent): void => {
    if (!key) return;
    const code = /^Key([A-Z])$/.exec(event.code ?? "")?.[1];
    const pressed = isInspectorKey(event, key) || (code !== undefined && isInspectorKey({ ...modifiers(event), key: code }, key));
    if (!pressed) return;
    event.preventDefault();
    element.hidden = !element.hidden;
  };
  if (key) document.addEventListener("keydown", onKey);
  return {
    element,
    open: () => void (element.hidden = false),
    close: () => void (element.hidden = true),
    toggle: () => void (element.hidden = !element.hidden),
    dispose: () => {
      document.removeEventListener("keydown", onKey);
      element.remove();
    },
  };
}

function modifiers(event: KeyboardEvent): Omit<InspectorKey, "key"> {
  return { altKey: event.altKey, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey };
}
