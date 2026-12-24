/**
 * A wait for a state that a program or a thread outside gives: the sink looks again and again, until a look has an
 * answer. The rounds, their timer and their clock are the loop of `@mark1russell7/service`.
 */
import type { Clock } from "@mark1russell7/service/clock";
import { loop, type Schedule } from "@mark1russell7/service/loop";

/** The settings of `lookUntil` */
export interface LookOptions {
  /** The name of the loop */
  readonly name: string;
  /** The time from the end of a look to the start of the next look, in milliseconds */
  readonly everyMs: number;
  /** The clock of the wait between two looks. The default is the real clock. */
  readonly clock?: Clock | undefined;
  /** An abort of this signal ends the wait between two looks at once. The next look then reads the signal, and answers. */
  readonly signal?: AbortSignal | undefined;
}

/** The schedule of the looks: one look at a time, with no jitter, no backoff and no limit of its own */
const lookSchedule = (everyMs: number): Schedule => ({
  from: "end",
  period: { value: everyMs, unit: "ms" },
  jitter: 0,
  first: { value: "infinite", unit: "s" },
  timeout: { value: "infinite", unit: "s" },
  backoff: null,
  overlap: "skip",
  lanes: 1,
  budget: null,
  hold: true,
  stable: null,
});

/**
 * This function looks until a look gives an answer. The first look is at once, with no timer.
 * @param look - It gives the answer, or undefined for one more look. It also decides about a limit and about an abort.
 * @returns The first answer. It rejects with the error of a look that throws. No timer stays after the end.
 */
export const lookUntil = async <T>(look: () => Promise<T | undefined>, { name, everyMs, clock, signal }: LookOptions): Promise<T> => {
  const answer = Promise.withResolvers<T>();
  const looks = loop(
    lookSchedule(everyMs),
    async () => {
      try {
        const value = await look();
        if (value !== undefined) answer.resolve(value);
      } catch (error) {
        // The loop goes on after a failed round. Here a failed look is the end.
        answer.reject(error);
      }
    },
    { name, ...(clock === undefined ? {} : { clock }) },
  );
  // A wake in a look starts the next look right after it, so no abort waits for the timer.
  const wake = (): void => void looks.wake();
  signal?.addEventListener("abort", wake, { once: true });
  looks.start();
  looks.wake();
  try {
    return await answer.promise;
  } finally {
    signal?.removeEventListener("abort", wake);
    await looks.stop();
  }
};
