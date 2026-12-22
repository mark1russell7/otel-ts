import { afterEach, describe, expect, it, vi } from "vitest";
import { ROOT_CONTEXT, TraceFlags, trace } from "@opentelemetry/api";
import { contextWith } from "../src/context.js";
import { inspectContext } from "../src/inspector.js";
import { CONTEXT_INSPECTOR_TAG, ContextInspectorElement, DEFAULT_INSPECTOR_KEY, isInspectorKey, mountContextInspector } from "../src/inspector-view.js";

const TRACE = "0af7651916cd43dd8448eb211c80319c";
const SPAN = "b7ad6b7169203331";

const shadow = (element: Element): ShadowRoot => {
  const root = element.shadowRoot;
  if (!root) throw new Error("no shadow root");
  return root;
};
const row = (element: Element, key: string): HTMLElement | null => shadow(element).querySelector(`tr[data-key="${key}"]`);
const press = (init: KeyboardEventInit): void => void document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("the context inspector panel", () => {
  it("shows each key with its value and source, and a missing key as missing", () => {
    const handle = mountContextInspector({
      key: null,
      open: true,
      read: () => inspectContext({ keys: ["session.id", "enduser.id"], sources: [{ name: "context", values: { "session.id": "s-1" } }], active: { traceId: TRACE, spanId: SPAN, sampled: true } }),
    });
    const element = handle.element;
    expect(element).toBeInstanceOf(ContextInspectorElement);
    expect(element.localName).toBe(CONTEXT_INSPECTOR_TAG);
    expect(row(element, "session.id")?.dataset["state"]).toBe("set");
    expect(row(element, "session.id")?.textContent).toContain("s-1");
    expect(row(element, "session.id")?.textContent).toContain("context");
    expect(row(element, "enduser.id")?.dataset["state"]).toBe("missing");
    expect(shadow(element).querySelector(".count")?.textContent).toBe("1 missing");
    expect(shadow(element).querySelector('[data-part="trace"]')?.textContent).toContain(TRACE);
  });

  it("reads the real context of the page by default", () => {
    const from = trace.setSpanContext(contextWith({ "session.id": "s-7" }, ROOT_CONTEXT), { traceId: TRACE, spanId: SPAN, traceFlags: TraceFlags.NONE });
    const handle = mountContextInspector({ key: null, open: true, from });
    expect(row(handle.element, "session.id")?.textContent).toContain("s-7");
    expect(shadow(handle.element).querySelector('[data-part="trace"]')?.textContent).toContain(SPAN);
  });

  it("reads again while it is open, and not while it is closed", () => {
    vi.useFakeTimers();
    let reads = 0;
    let value = "a";
    const handle = mountContextInspector({ key: null, refreshMs: 100, read: () => (reads++, inspectContext({ keys: ["workspace"], sources: [{ name: "bar", values: { workspace: value } }] })) });
    const before = reads;
    vi.advanceTimersByTime(500);
    expect(reads).toBe(before);

    handle.open();
    value = "b";
    vi.advanceTimersByTime(100);
    expect(row(handle.element, "workspace")?.textContent).toContain("b");

    handle.close();
    const closed = reads;
    vi.advanceTimersByTime(500);
    expect(reads).toBe(closed);
  });

  it("opens and closes with the key press, and the close button closes it", () => {
    const handle = mountContextInspector({ read: () => inspectContext({ keys: [], sources: [] }) });
    expect(handle.element.hidden).toBe(true);
    press({ key: "C", altKey: true, shiftKey: true });
    expect(handle.element.hidden).toBe(false);
    press({ key: "c", shiftKey: true });
    expect(handle.element.hidden).toBe(false);
    press({ key: "Ç", code: "KeyC", altKey: true, shiftKey: true });
    expect(handle.element.hidden).toBe(true);

    handle.open();
    (shadow(handle.element).querySelector('[data-action="close"]') as HTMLElement).click();
    expect(handle.element.hidden).toBe(true);

    handle.dispose();
    press({ key: "c", altKey: true, shiftKey: true });
    expect(handle.element.isConnected).toBe(false);
  });

  it("shows a failed read and does not throw", () => {
    const handle = mountContextInspector({ key: null, open: true, read: () => { throw new Error("no store"); } });
    expect(shadow(handle.element).textContent).toContain("The read failed: no store");
  });

  it("compares the modifiers of the key", () => {
    expect(isInspectorKey({ key: "c", altKey: true, shiftKey: true }, DEFAULT_INSPECTOR_KEY)).toBe(true);
    expect(isInspectorKey({ key: "c", altKey: true, shiftKey: true, ctrlKey: true }, DEFAULT_INSPECTOR_KEY)).toBe(false);
  });
});
