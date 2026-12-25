/**
 * A browser with a virtual clock that counts each callback and each write that the monitors of lag ask for. The real
 * monitors run on it, so a test measures their cost with no real time.
 */
import type { BrowserGlobals } from "@mark1russell7/lag";
import type { LagCost } from "../../src/lag-profile.js";

/** The browser, its counts and its clock */
export interface CountingBrowser {
  readonly globals: BrowserGlobals;
  /** Run the callbacks that are due in the next `seconds`, in the order of their times, and give the cost until then */
  run(seconds: number): LagCost;
}

interface Task {
  at: number;
  readonly run: () => void;
  readonly every: number | undefined;
}

/** A visible page of the browser. It has each API that a part of the profile needs. */
export function countingBrowser(): CountingBrowser {
  const counts = { animationFrames: 0, idleCallbacks: 0, messages: 0, timers: 0, peerCalls: 0, storageWrites: 0 };
  const tasks = new Map<number, Task>();
  let now = 0;
  let nextId = 1;
  const after = (ms: number, run: () => void, every?: number): number => {
    tasks.set(nextId, { at: now + ms, run, every });
    return nextId++;
  };
  const cancel = (id: number): void => void tasks.delete(id);
  const timer = (run: () => void) => (): void => {
    counts.timers += 1;
    run();
  };
  const target = { addEventListener: () => undefined, removeEventListener: () => undefined };

  class Port {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    other: Port | undefined;
    postMessage(data: unknown): void {
      counts.messages += 1;
      after(1, () => this.other?.onmessage?.({ data }));
    }
    close(): void {}
  }
  class Channel {
    readonly port1 = new Port();
    readonly port2 = new Port();
    constructor() {
      this.port1.other = this.port2;
      this.port2.other = this.port1;
    }
  }
  class Broadcast {
    onmessage: unknown = null;
    postMessage(): void {
      counts.peerCalls += 1;
    }
    close(): void {}
  }
  class Observer {
    static readonly supportedEntryTypes: readonly string[] = [];
    observe(): void {}
    disconnect(): void {}
    takeRecords(): unknown[] {
      return [];
    }
  }

  const globals = {
    ...target,
    document: { ...target, visibilityState: "visible", prerendering: false, wasDiscarded: false, location: { href: "https://app.example/" } },
    performance: { now: () => now, timeOrigin: 1_700_000_000_000, getEntriesByType: () => [], memory: { usedJSHeapSize: 1, totalJSHeapSize: 2, jsHeapSizeLimit: 4 } },
    // A nested timer of a browser waits for 4 ms or longer
    setTimeout: (run: () => void, ms: number) => after(Math.max(ms, 4), timer(run)),
    clearTimeout: cancel,
    setInterval: (run: () => void, ms: number) => after(Math.max(ms, 4), timer(run), Math.max(ms, 4)),
    clearInterval: cancel,
    requestAnimationFrame: (run: (time: number) => void) => {
      counts.animationFrames += 1;
      return after(16 - (now % 16), () => run(now));
    },
    cancelAnimationFrame: cancel,
    requestIdleCallback: (run: (deadline: unknown) => void) => {
      counts.idleCallbacks += 1;
      return after(50, () => run({ timeRemaining: () => 10, didTimeout: false }));
    },
    cancelIdleCallback: cancel,
    queueMicrotask: (run: () => void) => void after(0, run),
    MessageChannel: Channel,
    BroadcastChannel: Broadcast,
    PerformanceObserver: Observer,
    PressureObserver: Observer,
    AbortController,
    localStorage: { getItem: () => null, setItem: () => void (counts.storageWrites += 1), removeItem: () => undefined, key: () => null, length: 0 },
    navigator: {
      locks: {
        request: (_name: string, _options: unknown, held?: () => unknown) => {
          counts.peerCalls += 1;
          return Promise.resolve(held?.());
        },
      },
    },
  };

  return {
    globals: globals as unknown as BrowserGlobals,
    run: (seconds) => {
      const end = now + seconds * 1000;
      for (let step = 0; ; step++) {
        // A chain of callbacks with no delay does not end
        if (step > 400_000) throw new Error(`The browser ran ${step} callbacks at ${now} ms`);
        let due: [number, Task] | undefined;
        for (const entry of tasks) if (entry[1].at <= end && (due === undefined || entry[1].at < due[1].at)) due = entry;
        if (due === undefined) break;
        const [id, task] = due;
        now = task.at;
        if (task.every === undefined) tasks.delete(id);
        else task.at = now + task.every;
        task.run();
      }
      now = end;
      return { seconds: end / 1000, ...counts };
    },
  };
}
