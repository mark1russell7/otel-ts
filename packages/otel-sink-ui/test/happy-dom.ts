/** Helpers of the UI tests that run in happy-dom. They are not part of the package. */
import { afterEach } from "vitest";

/** happy-dom has no canvas, and Grafana measures text on a canvas. This function gives each canvas a context that measures a character as 7 px. */
export const stubCanvas = (): void => {
  HTMLCanvasElement.prototype.getContext = function getContext() {
    return new Proxy({ measureText: (value: string) => ({ width: value.length * 7 }) }, { get: (target, key) => (key in target ? target[key as "measureText"] : () => undefined) });
  } as unknown as HTMLCanvasElement["getContext"];
};

/** This function waits until `find` gives a value, and gives the value. It fails with the text of the page after about 3 s. */
export const until = async <T>(find: () => T | null | undefined | false, what = "the element"): Promise<T> => {
  for (let i = 0; i < 300; i++) {
    const found = find();
    if (found !== null && found !== undefined && found !== false) return found;
    await new Promise((ok) => setTimeout(ok, 10));
  }
  throw new Error(`${what} did not come. The page is: ${document.body.textContent?.slice(0, 600)}`);
};

/** The count of the event listeners that a test added and did not remove, by the target and the type of the event. */
export interface ListenerLedger {
  /** The listeners that are still on a target that is not inside `inside`. */
  open(inside: Element): string[];
  stop(): void;
}

/** This function counts the listeners that code adds to and removes from each event target, from now on. */
export const watchListeners = (): ListenerLedger => {
  const live = new Map<EventTarget, Map<string, number>>();
  const owners = new Set<{ addEventListener: unknown; removeEventListener: unknown }>();
  for (let proto: object | null = Object.getPrototypeOf(window); proto !== null; proto = Object.getPrototypeOf(proto)) {
    if (Object.hasOwn(proto, "addEventListener")) owners.add(proto as never);
  }
  const restore: (() => void)[] = [];
  const ids = new WeakMap<object, number>();
  let next = 0;
  const idOf = (listener: unknown): number => {
    if (typeof listener !== "function" && (typeof listener !== "object" || listener === null)) return 0;
    let id = ids.get(listener as object);
    if (id === undefined) ids.set(listener as object, (id = ++next));
    return id;
  };
  const keyOf = (type: string, listener: unknown, options: unknown): string =>
    `${type}|${idOf(listener)}|${typeof options === "boolean" ? options : (options as { capture?: boolean } | undefined)?.capture === true}`;
  for (const owner of owners) {
    const add = owner.addEventListener as (this: EventTarget, ...args: unknown[]) => unknown;
    const remove = owner.removeEventListener as (this: EventTarget, ...args: unknown[]) => unknown;
    owner.addEventListener = function (this: EventTarget, type: string, listener: unknown, options?: unknown) {
      const per = live.get(this) ?? new Map<string, number>();
      live.set(this, per);
      const key = keyOf(type, listener, options);
      per.set(key, 1);
      return add.call(this, type, listener, options);
    };
    owner.removeEventListener = function (this: EventTarget, type: string, listener: unknown, options?: unknown) {
      live.get(this)?.delete(keyOf(type, listener, options));
      return remove.call(this, type, listener, options);
    };
    restore.push(() => {
      owner.addEventListener = add;
      owner.removeEventListener = remove;
    });
  }
  return {
    open: (inside) => {
      const out: string[] = [];
      for (const [target, per] of live) {
        if (target instanceof Node && inside.contains(target)) continue;
        if (target instanceof Node && !target.isConnected && target !== document) continue;
        for (const key of per.keys()) out.push(`${target === window ? "window" : target === document ? "document" : (target as { constructor: { name: string } }).constructor.name} ${key.split("|")[0]}`);
      }
      return out;
    },
    stop: () => restore.forEach((undo) => undo()),
  };
};

/** This function removes the pages that a test left in the document. */
export const cleanPages = (): void => {
  afterEach(() => {
    document.body.innerHTML = "";
  });
};
