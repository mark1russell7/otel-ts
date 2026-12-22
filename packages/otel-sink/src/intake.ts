/**
 * The counts of the intake: the exports of each signal by their outcome, and the bytes of the stored exports. The
 * receiver adds to them, and the metrics of the sink read them. Thus a reader gets the rate of the exports and the
 * mean size of a body from two readings.
 */

/** The signals of the receiver, with the names of the store. The profiles are the fourth one. */
export const INTAKE_SIGNALS = ["spans", "logs", "points", "profiles"] as const;
/** A signal of the receiver */
export type IntakeSignal = (typeof INTAKE_SIGNALS)[number];

/**
 * The outcomes of an export. The store has the rows of a `stored` export. The receiver answered 4xx to a `refused`
 * export. A `failed` export ended with an error of the sink, for example a store that cannot write.
 */
export const INTAKE_OUTCOMES = ["stored", "refused", "failed"] as const;
/** The outcome of an export */
export type IntakeOutcome = (typeof INTAKE_OUTCOMES)[number];

/** The counts of one signal after the start of the sink */
export type IntakeCount = { readonly [outcome in IntakeOutcome]: number } & {
  /** The bytes of the bodies of the stored exports, as the sink received them: before the decompression of gzip */
  readonly bytes: number;
};

/** The counts of the intake after the start of the sink, by signal */
export type IntakeCounts = { readonly [signal in IntakeSignal]: IntakeCount };

/** The intake counts each export of the receiver one time. */
export interface Intake {
  /** This method counts one stored export and the bytes of its body. */
  stored(signal: IntakeSignal, bytes: number): void;
  /** This method counts one export with no stored row. */
  lost(signal: IntakeSignal, outcome: Exclude<IntakeOutcome, "stored">): void;
  /** This method gives the counts at this time. */
  counts(): IntakeCounts;
}

/** This function gives an intake with each count at 0. */
export const createIntake = (): Intake => {
  const zero = (): { -readonly [key in keyof IntakeCount]: number } => ({ stored: 0, refused: 0, failed: 0, bytes: 0 });
  const counts = { spans: zero(), logs: zero(), points: zero(), profiles: zero() };
  return {
    stored: (signal, bytes) => {
      counts[signal].stored += 1;
      counts[signal].bytes += bytes;
    },
    lost: (signal, outcome) => {
      counts[signal][outcome] += 1;
    },
    counts: () => ({ spans: { ...counts.spans }, logs: { ...counts.logs }, points: { ...counts.points }, profiles: { ...counts.profiles } }),
  };
};
