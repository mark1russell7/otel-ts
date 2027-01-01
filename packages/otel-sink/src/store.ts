/**
 * The store of the sink: one SQLite file with a table for each signal. Each row has its size in bytes, and triggers
 * keep the sum of each table in the table `sizes`. Thus the prune reads one row to know the size of a signal.
 *
 * A log record whose event name matches an event rule goes to the table `events`, with the pattern of its rule. The
 * table `sizes` has a row for each rule, and the prune of a rule reads that row.
 *
 * A metric point whose metric matches a metric rule stays in the table `points`, with the pattern of its rule in the
 * column `rule`. Thus each query of the points reads one table. The points of each rule have their own size row.
 *
 * The tables `resources` and `scopes` keep each resource and each scope once, and each row has their ids. Triggers
 * count the rows of each one, and the prune deletes a resource or a scope with no rows. The links of a span are in the
 * table `span_links`, and a trigger deletes them with the last row of their span.
 *
 * A profile is a row of the table `profiles`, with a row in `samples` for each of its stacks. The table `stacks` keeps
 * each stack once. The profiles have a rule of their own (`profileRuleOf`). The size of the profiles counts each stack
 * once: a trigger adds its bytes when the stack comes in, and the delete of its last sample deletes it and its bytes.
 */
import { backoffDelay, type Backoff } from "@mark1russell7/service/backoff";
import {
  CHECKPOINT_EVERY_MS,
  checkpoint,
  DEFAULT_AUTOCHECKPOINT_PAGES,
  hasNoopCheckpoint,
  migrate,
  openDatabase,
  setAutocheckpoint,
  startCheckpointWorker,
  transaction,
  type CheckpointNote,
  type CheckpointOutcome,
  type CheckpointWorker,
  type Migration,
} from "@mark1russell7/sqlite";
import { checkpointTelemetry, sqliteTrace } from "@mark1russell7/sqlite/otel";
import { context } from "@opentelemetry/api";
import { suppressTracing } from "@opentelemetry/core";
import { resolve } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { ID_COLUMNS, idBytes, idOfText, idValue } from "./ids.ts";
import { startLogStarter, type LogStarter } from "./log-start.ts";
import { lookUntil } from "./look-until.ts";
import type { LogRow, PointRow, ResourceRow, RowContext, ScopeRow, SpanLinkRow, SpanRow } from "./otlp.ts";
import type { ProfileRow, SampleRow, StackRow } from "./profile-otlp.ts";
import { DEFAULT_RETENTION, eventRuleOf, HARD_LIMIT_BYTES, metricRuleOf, profileRuleOf, retentionProblems, SIGNALS, type EventRule, type MetricRule, type RetentionRules, type Signal } from "./retention.ts";
import { setResourceLabels } from "./resource-labels.ts";

/**
 * The size that the store counts for a row: the bytes of its text, 8 bytes for each number, and 32 bytes for the row.
 * A row counts 8 bytes for the id of its resource and 8 for the id of its scope, not the bytes of the resource. The
 * table `resources` keeps each resource once. A span also counts its status message, its events and its links.
 * A metric point also counts its unit, its exemplars and its start time.
 */
export const ROW_OVERHEAD = 32;

/** The column of the time of each signal, in nanoseconds since the epoch */
export const TIME_COLUMN: { readonly [signal in Signal]: string } = { spans: "start_ns", logs: "time_ns", points: "time_ns" };

const sizeTriggers = (signal: Signal | "profiles"): string =>
  `CREATE TRIGGER ${signal}_insert AFTER INSERT ON ${signal} BEGIN UPDATE sizes SET rows = rows + 1, bytes = bytes + NEW.bytes WHERE signal = '${signal}'; END;
   CREATE TRIGGER ${signal}_delete AFTER DELETE ON ${signal} BEGIN UPDATE sizes SET rows = rows - 1, bytes = bytes - OLD.bytes WHERE signal = '${signal}'; END;`;

/** The tables whose rows have a resource and a scope */
const CONTEXT_TABLES = ["spans", "logs", "events", "points"] as const;

/**
 * The triggers that count the rows of each resource and each scope. The prune deletes a resource or a scope when no
 * row uses it. A row with no resource or no scope (null) counts for nothing.
 */
const referenceTriggers = (table: string): string =>
  ["resource", "scope"]
    .map((kind) => {
      const target = kind === "resource" ? "resources" : "scopes";
      return `CREATE TRIGGER ${table}_${kind}_insert AFTER INSERT ON ${table} WHEN NEW.${kind}_id IS NOT NULL BEGIN
       UPDATE ${target} SET refs = refs + 1 WHERE id = NEW.${kind}_id; END;
     CREATE TRIGGER ${table}_${kind}_delete AFTER DELETE ON ${table} WHEN OLD.${kind}_id IS NOT NULL BEGIN
       UPDATE ${target} SET refs = refs - 1 WHERE id = OLD.${kind}_id; END;`;
    })
    .join("\n");

/** The steps of the schema. Do not change a step: add a new one. */
export const MIGRATIONS: readonly Migration[] = [
  `CREATE TABLE spans (trace_id TEXT NOT NULL, span_id TEXT NOT NULL, parent_id TEXT, service TEXT NOT NULL, name TEXT NOT NULL,
     kind INTEGER, start_ns INTEGER NOT NULL, end_ns INTEGER NOT NULL, status INTEGER NOT NULL, attributes TEXT NOT NULL, bytes INTEGER NOT NULL);
   CREATE INDEX spans_start ON spans (start_ns);
   CREATE INDEX spans_service_start ON spans (service, start_ns);
   CREATE INDEX spans_trace ON spans (trace_id);
   CREATE INDEX spans_errors ON spans (start_ns) WHERE status = 2;
   CREATE TABLE logs (time_ns INTEGER NOT NULL, service TEXT NOT NULL, severity INTEGER, body TEXT, trace_id TEXT, span_id TEXT,
     attributes TEXT NOT NULL, bytes INTEGER NOT NULL);
   CREATE INDEX logs_time ON logs (time_ns);
   CREATE INDEX logs_service_time ON logs (service, time_ns);
   CREATE INDEX logs_trace ON logs (trace_id);
   CREATE INDEX logs_errors ON logs (time_ns) WHERE severity >= 17;
   CREATE TABLE points (time_ns INTEGER NOT NULL, service TEXT NOT NULL, metric TEXT NOT NULL, attributes TEXT NOT NULL,
     value REAL, histogram TEXT, bytes INTEGER NOT NULL);
   CREATE INDEX points_time ON points (time_ns);
   CREATE INDEX points_metric_time ON points (metric, time_ns);
   CREATE TABLE sizes (signal TEXT PRIMARY KEY, rows INTEGER NOT NULL, bytes INTEGER NOT NULL);
   INSERT INTO sizes (signal, rows, bytes) VALUES ('spans', 0, 0), ('logs', 0, 0), ('points', 0, 0);
   ${SIGNALS.map(sizeTriggers).join("\n")}`,
  `ALTER TABLE logs ADD COLUMN event_name TEXT;
   CREATE INDEX logs_event_time ON logs (event_name, time_ns) WHERE event_name IS NOT NULL;
   CREATE TABLE events (time_ns INTEGER NOT NULL, service TEXT NOT NULL, severity INTEGER, body TEXT, trace_id TEXT, span_id TEXT,
     attributes TEXT NOT NULL, event_name TEXT NOT NULL, rule TEXT NOT NULL, bytes INTEGER NOT NULL);
   CREATE INDEX events_rule_time ON events (rule, time_ns);
   CREATE INDEX events_name_time ON events (event_name, time_ns);
   CREATE INDEX events_trace ON events (trace_id);
   CREATE TRIGGER events_insert AFTER INSERT ON events BEGIN
     INSERT INTO sizes (signal, rows, bytes) VALUES ('event:' || NEW.rule, 1, NEW.bytes)
       ON CONFLICT (signal) DO UPDATE SET rows = rows + 1, bytes = bytes + excluded.bytes; END;
   CREATE TRIGGER events_delete AFTER DELETE ON events BEGIN
     UPDATE sizes SET rows = rows - 1, bytes = bytes - OLD.bytes WHERE signal = 'event:' || OLD.rule; END;
   CREATE TRIGGER events_rule AFTER UPDATE OF rule ON events BEGIN
     UPDATE sizes SET rows = rows - 1, bytes = bytes - OLD.bytes WHERE signal = 'event:' || OLD.rule;
     INSERT INTO sizes (signal, rows, bytes) VALUES ('event:' || NEW.rule, 1, NEW.bytes)
       ON CONFLICT (signal) DO UPDATE SET rows = rows + 1, bytes = bytes + excluded.bytes; END;`,
  // The full record: the resource and the scope of each row, once in their own tables, and the status message, the
  // events and the links of each span. The rows from before this step have no resource and no scope (null).
  `CREATE TABLE resources (id INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE, attributes TEXT NOT NULL, refs INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE scopes (id INTEGER PRIMARY KEY, name TEXT NOT NULL, version TEXT NOT NULL, refs INTEGER NOT NULL DEFAULT 0, UNIQUE (name, version));
   ${CONTEXT_TABLES.map((table) => `ALTER TABLE ${table} ADD COLUMN resource_id INTEGER; ALTER TABLE ${table} ADD COLUMN scope_id INTEGER;`).join("\n")}
   ALTER TABLE spans ADD COLUMN status_message TEXT;
   ALTER TABLE spans ADD COLUMN events TEXT;
   CREATE TABLE span_links (trace_id TEXT NOT NULL, span_id TEXT NOT NULL, linked_trace_id TEXT NOT NULL, linked_span_id TEXT NOT NULL, attributes TEXT NOT NULL);
   CREATE UNIQUE INDEX span_links_span ON span_links (trace_id, span_id, linked_trace_id, linked_span_id);
   CREATE INDEX span_links_linked ON span_links (linked_trace_id, linked_span_id);
   CREATE TRIGGER spans_links AFTER DELETE ON spans
     WHEN EXISTS (SELECT 1 FROM span_links WHERE trace_id = OLD.trace_id AND span_id = OLD.span_id) BEGIN
     DELETE FROM span_links WHERE trace_id = OLD.trace_id AND span_id = OLD.span_id
       AND NOT EXISTS (SELECT 1 FROM spans WHERE trace_id = OLD.trace_id AND span_id = OLD.span_id); END;
   ${CONTEXT_TABLES.map(referenceTriggers).join("\n")}`,
  // The profiles: each profile is a row, with a row of samples for each of its stacks. The table `stacks` keeps each
  // stack once, by the hash of its frames. A trigger counts the samples of each stack, and the prune deletes a stack
  // with no samples. The delete of a profile deletes its samples.
  `CREATE TABLE stacks (id INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE, frames TEXT NOT NULL, refs INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE profiles (id INTEGER PRIMARY KEY, profile_id TEXT, service TEXT NOT NULL, time_ns INTEGER NOT NULL, duration_ns INTEGER NOT NULL,
     sample_type TEXT NOT NULL, sample_unit TEXT NOT NULL, period INTEGER, resource_id INTEGER, scope_id INTEGER, bytes INTEGER NOT NULL);
   CREATE INDEX profiles_time ON profiles (time_ns);
   CREATE INDEX profiles_service_time ON profiles (service, time_ns);
   CREATE TABLE samples (profile INTEGER NOT NULL, stack_id INTEGER NOT NULL, count INTEGER NOT NULL, total INTEGER NOT NULL, offsets_us TEXT);
   CREATE INDEX samples_profile ON samples (profile);
   INSERT INTO sizes (signal, rows, bytes) VALUES ('profiles', 0, 0);
   ${sizeTriggers("profiles")}
   ${referenceTriggers("profiles")}
   CREATE TRIGGER samples_stack_insert AFTER INSERT ON samples BEGIN UPDATE stacks SET refs = refs + 1 WHERE id = NEW.stack_id; END;
   CREATE TRIGGER samples_stack_delete AFTER DELETE ON samples BEGIN UPDATE stacks SET refs = refs - 1 WHERE id = OLD.stack_id; END;
   CREATE TRIGGER profiles_samples AFTER DELETE ON profiles BEGIN DELETE FROM samples WHERE profile = OLD.id; END;`,
  // The record of the checks of the shape of the traces: one row for each reading of each run. A run is the end of its
  // window (`at_ms`). The retention rules do not apply: the check keeps the newest runs (`SHAPE_RECORD_KEEP`).
  `CREATE TABLE shape_runs (at_ms INTEGER NOT NULL, service TEXT NOT NULL, measure TEXT NOT NULL, value REAL NOT NULL,
     PRIMARY KEY (at_ms, service, measure)) WITHOUT ROWID;`,
  // The unit of each metric point, in the form of UCUM. The rows from before this step have no unit (null).
  "ALTER TABLE points ADD COLUMN unit TEXT;",
  // The exemplars of each metric point, as JSON text. The rows from before this step have none (null).
  "ALTER TABLE points ADD COLUMN exemplars TEXT;",
  // The index on the trace also holds the span id. The read of one span by its trace and its id is then one step of
  // the index, not a read of each span of the trace. The service graph reads the parent of each call in this way. The
  // index keeps its name, so the count of the indexes of a row stays the same.
  "DROP INDEX spans_trace; CREATE INDEX spans_trace ON spans (trace_id, span_id);",
  // The notes of persons on the charts (`./annotations.ts`). The retention rules do not apply: a person deletes a note.
  `CREATE TABLE notes (id INTEGER PRIMARY KEY, time_ms INTEGER NOT NULL, time_end_ms INTEGER, text TEXT NOT NULL, tags TEXT NOT NULL,
     login TEXT, created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL);
   CREATE INDEX notes_time ON notes (time_ms);`,
  // The size of the profiles counts each stack once. Before this step, each sample counted the frames of its stack
  // again. The step gives each stack its bytes, deletes the stacks with no samples, takes the frames of the stacks off
  // each profile, and counts the size of the profiles again. The delete of the last sample of a stack deletes the stack.
  `ALTER TABLE stacks ADD COLUMN bytes INTEGER NOT NULL DEFAULT 0;
   UPDATE stacks SET bytes = ${ROW_OVERHEAD} + 8 * 2 + 2 * length(CAST(hash AS BLOB)) + length(CAST(frames AS BLOB));
   DELETE FROM stacks WHERE refs <= 0;
   UPDATE profiles SET bytes = bytes - coalesce((SELECT sum(length(CAST(st.hash AS BLOB)) + length(CAST(st.frames AS BLOB)))
     FROM samples s JOIN stacks st ON st.id = s.stack_id WHERE s.profile = profiles.id), 0);
   UPDATE sizes SET bytes = (SELECT coalesce(sum(bytes), 0) FROM profiles) + (SELECT coalesce(sum(bytes), 0) FROM stacks) WHERE signal = 'profiles';
   CREATE TRIGGER stacks_insert AFTER INSERT ON stacks BEGIN UPDATE sizes SET bytes = bytes + NEW.bytes WHERE signal = 'profiles'; END;
   CREATE TRIGGER stacks_delete AFTER DELETE ON stacks BEGIN UPDATE sizes SET bytes = bytes - OLD.bytes WHERE signal = 'profiles'; END;
   DROP TRIGGER samples_stack_delete;
   CREATE TRIGGER samples_stack_delete AFTER DELETE ON samples BEGIN
     UPDATE stacks SET refs = refs - 1 WHERE id = OLD.stack_id;
     DELETE FROM stacks WHERE id = OLD.stack_id AND refs <= 0; END;`,
  // The retired services of the shape record: one row for each retire. The retention rules do not apply.
  `CREATE TABLE shape_retired (service TEXT NOT NULL, at_ms INTEGER NOT NULL, reason TEXT NOT NULL,
     PRIMARY KEY (service, at_ms)) WITHOUT ROWID;`,
  // The time of the newest record of each service, of each signal. The table of the points has no index on the service,
  // so a query cannot find this time in few steps. Each insert writes one row for each of its services. The step reads
  // the spans and the logs through their indexes. The points of a service count from its next export.
  `CREATE TABLE service_newest (service TEXT PRIMARY KEY, time_ns INTEGER NOT NULL) WITHOUT ROWID;
   INSERT INTO service_newest (service, time_ns)
     SELECT service, min(max(time_ns), unixepoch() * 1000000000) FROM (
       SELECT service, max(start_ns) AS time_ns FROM spans GROUP BY service UNION ALL
       SELECT service, max(time_ns) FROM logs GROUP BY service) GROUP BY service;`,
  // The span of the samples of a stack, for an export whose samples have links to spans. A row from before the step has none.
  `ALTER TABLE samples ADD COLUMN trace_id TEXT;
   ALTER TABLE samples ADD COLUMN span_id TEXT;`,
  // The silences that persons add at run time (`./silences.ts`). The retention rules do not apply: an add removes the
  // silences of an old end.
  `CREATE TABLE silences (id TEXT PRIMARY KEY, matchers TEXT NOT NULL, starts_ms INTEGER NOT NULL, ends_ms INTEGER NOT NULL,
     comment TEXT, created_by TEXT NOT NULL, created_ms INTEGER NOT NULL) WITHOUT ROWID;
   CREATE INDEX silences_end ON silences (ends_ms);`,
  // The metric rule of each point, or null for a point with the rule of the points. The size of the points then counts
  // only the points with no rule, and the size of each rule its own points. A point from before the step has no rule.
  // The open of the store gives it its rule (`reassignPoints`).
  `ALTER TABLE points ADD COLUMN rule TEXT;
   DROP TRIGGER points_insert;
   DROP TRIGGER points_delete;
   CREATE TRIGGER points_insert AFTER INSERT ON points BEGIN
     UPDATE sizes SET rows = rows + 1, bytes = bytes + NEW.bytes WHERE signal = coalesce('metric:' || NEW.rule, 'points'); END;
   CREATE TRIGGER points_delete AFTER DELETE ON points BEGIN
     UPDATE sizes SET rows = rows - 1, bytes = bytes - OLD.bytes WHERE signal = coalesce('metric:' || OLD.rule, 'points'); END;
   CREATE TRIGGER points_rule AFTER UPDATE OF rule ON points BEGIN
     UPDATE sizes SET rows = rows - 1, bytes = bytes - OLD.bytes WHERE signal = coalesce('metric:' || OLD.rule, 'points');
     UPDATE sizes SET rows = rows + 1, bytes = bytes + NEW.bytes WHERE signal = coalesce('metric:' || NEW.rule, 'points'); END;`,
  // The time from which a counter or a histogram counts. The rows from before this step have none (null).
  "ALTER TABLE points ADD COLUMN start_ns INTEGER;",
  // The trace ids and the span ids as 16 and 8 bytes (`./ids.ts`). The step writes each old row again, in one
  // transaction. The indexes of the ids go first and come back at the end, so an old row does not change them two times.
  // An old row keeps its count of bytes: 32 to 48 too many for each id pair, until the retention deletes the row.
  `DROP INDEX spans_trace; DROP INDEX logs_trace; DROP INDEX events_trace; DROP INDEX span_links_span; DROP INDEX span_links_linked;
   ${Object.entries(ID_COLUMNS)
     .map(([table, columns]) => `UPDATE ${table} SET ${columns.map((column) => `${column} = ${idOfText(column)}`).join(", ")} WHERE ${columns.map((column) => `${column} IS NOT NULL`).join(" OR ")};`)
     .join("\n   ")}
   CREATE INDEX spans_trace ON spans (trace_id, span_id);
   CREATE INDEX logs_trace ON logs (trace_id);
   CREATE INDEX events_trace ON events (trace_id);
   CREATE UNIQUE INDEX span_links_span ON span_links (trace_id, span_id, linked_trace_id, linked_span_id);
   CREATE INDEX span_links_linked ON span_links (linked_trace_id, linked_span_id);`,
];

/** The key of the size of the events of a rule in the table `sizes`: `event:` and the pattern of the rule */
export const eventSizeKey = (pattern: string): string => `event:${pattern}`;

/** The key of the size of the points of a metric rule in the table `sizes`: `metric:` and the pattern of the rule */
export const metricSizeKey = (pattern: string): string => `metric:${pattern}`;

/** The columns of a log record that the tables `logs` and `events` share */
const LOG_FIELDS = "time_ns, service, severity, body, trace_id, span_id, attributes, event_name, resource_id, scope_id";

/** The size of a signal in the store */
export interface SignalSize {
  readonly rows: number;
  readonly bytes: number;
}

/** The rows that a prune deleted for one signal: past the age, and past the size */
export interface SignalPrune {
  readonly aged: number;
  readonly capped: number;
}

/**
 * The result of a prune: the rows that it deleted for each signal and for each event rule and metric rule, and if it is done.
 * It also gives the time of the prune and the count of its deletes.
 */
export type Pruned = { readonly [signal in Signal]: SignalPrune } & {
  readonly profiles: SignalPrune;
  readonly events: { readonly [pattern: string]: SignalPrune };
  readonly metrics: { readonly [pattern: string]: SignalPrune };
  readonly done: boolean;
  /** The time of the prune on the clock of the store, in milliseconds. The thread did no other work in this time. */
  readonly ms: number;
  /** The count of the deletes of the prune. Each check of a part is one delete, also when it deletes nothing. */
  readonly deletes: number;
  /** The part of `ms` that the free of the empty pages took, in milliseconds */
  readonly vacuumMs: number;
  /** The longest step of each kind in the prune. The budget check comes between two steps, so it cannot stop one step. */
  readonly steps: PruneSteps;
};

/**
 * The longest step of each kind in one prune, in milliseconds. A kind with no step in the prune has 0.
 *
 * - `statement`: one delete statement with its triggers, from the start of its transaction.
 * - `commit`: the commit of one delete. It holds the checkpoint of the write-ahead log when the commit starts one.
 * - `sweep`: the delete of the resources and the scopes that no row uses, in one transaction.
 * - `vacuum`: one step of the free of the empty pages.
 */
export interface PruneSteps {
  readonly statement: number;
  readonly commit: number;
  readonly sweep: number;
  readonly vacuum: number;
}

/**
 * The limits of one prune. A prune stops at the first limit that it reaches, and then `done` is false. The next prune
 * starts at the part where it stopped.
 */
export interface PruneLimits {
  /** The most deletes of the prune. The default is no bound. */
  readonly batches?: number | undefined;
  /**
   * The time budget of the prune, in milliseconds. The prune gives each delete the count of rows that the measured cost
   * of a row lets end in the budget. It starts no delete after the budget. The first delete of each prune always runs,
   * so each prune makes progress. That delete has 16 rows at least, so it measures the cost of a row again. The default
   * is no bound.
   */
  readonly budgetMs?: number | undefined;
}

/** The measured cost of a prune, for each part of the store */
export type RowCosts = { readonly [signal in Signal]: number | undefined } & {
  readonly profiles: number | undefined;
  readonly events: { readonly [pattern: string]: number | undefined };
  readonly metrics: { readonly [pattern: string]: number | undefined };
};

/** The times of the prunes after the store opened. The values are in memory, thus they start at 0 when the store opens again. */
export interface PruneStats {
  /** The count of the prunes */
  readonly prunes: number;
  /** The sum of the times of the prunes, in milliseconds */
  readonly totalMs: number;
  /** The longest prune, in milliseconds: the longest time that one prune held the thread */
  readonly longestMs: number;
  /**
   * The longest write that started the write-ahead log before a prune of `pruneStep`, in milliseconds. A thread
   * of its own does this write and the sync of the header of the log, so the event loop goes on. When that thread does
   * not run, the write holds the event loop. It is no part of `longestMs`.
   */
  readonly longestLogStartMs: number;
  /** The time of the last prune, in milliseconds */
  readonly lastMs: number;
  /** The value is true when the last prune stopped at a limit with work left */
  readonly behind: boolean;
  /**
   * The measured time of the delete of one row of each part, in milliseconds: a moving mean over the deletes. It holds
   * the work of the triggers and the indexes of the row. A part with no measure has `undefined`.
   */
  readonly rowCostMs: RowCosts;
}

/**
 * The place of the checkpoints of the write-ahead log of a store.
 *
 * - `commit`: the commit that takes the log past 1000 pages does the checkpoint, on the thread of the store.
 * - `starting`: the worker thread starts. Until its start, the commits do the checkpoints.
 * - `worker`: only the worker thread does the checkpoints. No commit of the store holds the thread for the copy and its sync.
 */
export type CheckpointPlace = "commit" | "starting" | "worker";

/** The kinds of the notes of the worker of checkpoints */
export type CheckpointNoteKind = CheckpointNote["kind"];

/** The kinds of the notes of the worker of checkpoints, in a fixed order */
export const CHECKPOINT_NOTE_KINDS: readonly CheckpointNoteKind[] = ["behind", "caught-up", "slow", "fault"];

/**
 * The end of a hold of a prune for the worker of checkpoints.
 *
 * - `none`: the worker does not do the checkpoints, or it ended. Thus the hold did not wait.
 * - `caught-up`: after a round of the worker, the log had `HOLD_PAGES` pages or fewer that wait for a copy.
 * - `fault`: the checkpoint of the round failed. The notes of the worker count the faults.
 * - `limit`: the hold stopped at its longest time, and the log had more pages that wait for a copy.
 * - `abort`: the signal of the caller aborted.
 */
export type HoldEnd = "none" | "caught-up" | "fault" | "limit" | "abort";

/** The ends of a hold, in a fixed order */
export const HOLD_ENDS: readonly HoldEnd[] = ["none", "caught-up", "fault", "limit", "abort"];

/** One hold of a prune for the worker of checkpoints */
export interface Hold {
  /** The time of the hold, in milliseconds */
  readonly ms: number;
  /** The cause of the end of the hold */
  readonly end: HoldEnd;
}

/**
 * The pages of the log that a hold leaves to the worker of checkpoints: 256 KiB with pages of 4 KiB. A prune then starts
 * with almost no copy left, and the log starts again at its first page.
 */
export const HOLD_PAGES = 64;

/** The longest hold of a prune for the worker of checkpoints, in milliseconds. Thus a slow worker does not stop the prunes. */
export const HOLD_MAX_MS = 1000;

/** The time between two looks of a hold, in milliseconds. A look before the time of the next round does nothing. */
const HOLD_READ_MS = 5;
/**
 * The wait between two rounds of a hold, when a reader stopped the copy, in milliseconds: it doubles from 5 to 100. Each
 * round gives a span, a duration and a log record, thus a reader that stays makes no flood of them.
 */
const HOLD_ROUNDS: Backoff = { base: HOLD_READ_MS, cap: 100 };

/** The hold of a prune that is done: the step does not hold */
const NO_HOLD: Hold = { ms: 0, end: "none" };

/** One step of the retention: the start of the log, one prune, and the hold after it */
export interface PruneStep {
  /** The time of the write that started the log before the prune, in milliseconds. It is 0 with the checkpoints at a commit. */
  readonly logStartMs: number;
  readonly pruned: Pruned;
  readonly hold: Hold;
}

/** The state of the checkpoints of a store. The counts are in memory, thus they start at 0 when the store opens again. */
export interface CheckpointStats {
  /** The place of the checkpoints at the time of the call. A worker that ends with no stop gives the place `commit` again. */
  readonly place: CheckpointPlace;
  /** The count of the notes of the worker by kind: `behind`, `caught-up`, `slow` and `fault` */
  readonly notes: { readonly [kind in CheckpointNoteKind]: number };
  /** The last note of the worker, or `undefined` */
  readonly lastNote: CheckpointNote | undefined;
  /** The text of the end of a worker that ended with no stop or did not start, or `undefined` */
  readonly ended: string | undefined;
  /** The count of the holds of the prunes for the worker, by their end */
  readonly holds: { readonly [end in HoldEnd]: number };
  /** The sum of the times of the holds, in milliseconds */
  readonly holdMs: number;
}

/** The rows of one export */
export interface Rows {
  readonly spans?: readonly SpanRow[];
  readonly logs?: readonly LogRow[];
  readonly points?: readonly PointRow[];
  readonly profiles?: readonly ProfileRow[];
}

/** The store of the sink */
export interface Store {
  /** The connection, for the queries. Do not write through it: each write goes through the store. */
  readonly db: DatabaseSync;
  /** The rules of the store, with the rule of the profiles that `profileRuleOf` gives */
  readonly rules: RetentionRules;
  /** This method writes the rows in one transaction. Then it prunes each signal that is past its size. */
  insert(rows: Rows): void;
  /**
   * This promise resolves when no write of the store on its thread holds the write lock (refer to `pruneStep`). At each
   * other time, it resolves at once. An insert is synchronous, so an insert at the time of that write stops the event
   * loop. The receiver and the alert engine wait here before each insert, thus the loop goes on.
   */
  writable(): Promise<void>;
  /**
   * This method deletes the rows past the age of each signal at `nowMs`, then the oldest rows past each size. Each
   * delete is one transaction of at most `batch` rows. The prune stops at its limits (no bound by default), and then
   * `done` is false. A number is the limit `batches`. With a time budget, the prune sizes each delete from the measured
   * cost of a row. Thus a caller can let other work go between two parts of a long prune, for example the intake. The
   * next prune starts at the signal or the rule where the last one stopped. Thus each rule gets its turn, also
   * when one budget does not reach all the rules. With a time budget, the prune also frees the empty pages of the file
   * in its budget only, and the next prune frees the rest.
   */
  prune(nowMs: number, limits?: number | PruneLimits): Pruned;
  /** This method gives the times of the prunes and the measured cost of a row of each part. */
  pruneStats(): PruneStats;
  /**
   * This promise resolves when the checkpoints are at their place: at once for `commit`, and at the start of the worker for
   * `worker`. It also resolves when the worker does not start. Then the commits keep the checkpoints.
   */
  readonly checkpointsReady: Promise<void>;
  /** This method gives the place of the checkpoints of the write-ahead log, the notes of the worker and the holds. */
  checkpointStats(): CheckpointStats;
  /**
   * This method gives the pages of the write-ahead log that wait for a copy into the file. It gives `undefined` when the
   * SQLite of the store has no checkpoint mode `NOOP`, or after the close.
   */
  checkpointBehind(): number | undefined;
  /**
   * This method holds the next prune until the worker of checkpoints copied the log of the last prune. It asks the worker
   * for a round, until the log has `HOLD_PAGES` pages or fewer that wait for a copy. It waits for at most `maxMs`
   * (`HOLD_MAX_MS` by default). Thus no prune writes a large log that waits for a copy. A store with its checkpoints at
   * a commit does not wait.
   */
  holdForCheckpoints(options?: { readonly maxMs?: number | undefined; readonly signal?: AbortSignal | undefined }): Promise<Hold>;
  /**
   * This method does one prune in a pause of the worker of checkpoints. Then it holds the next prune with
   * `holdForCheckpoints`, when the prune is not done. Thus no copy and no sync of the worker share the disk with a delete.
   *
   * After a full copy, the next write starts the log again, and SQLite syncs the new header on the thread of that write.
   * Thus the step does a small write first, on a thread of its own, and the event loop goes on in the time of that sync.
   * The time of the sync is no part of the budget of the prune, and no part of the measured cost of a row. An insert at
   * the time of that write stops the event loop until the write ends. Thus a caller first waits for `writable`.
   *
   * A store with its checkpoints at a commit only prunes.
   */
  pruneStep(
    nowMs: number,
    limits?: number | PruneLimits,
    options?: { readonly maxHoldMs?: number | undefined; readonly signal?: AbortSignal | undefined },
  ): Promise<PruneStep>;
  /**
   * This method gives the count and the size of the rows of each signal, and of each event rule and metric rule by its
   * pattern. The size of `points` has only the points with no metric rule.
   */
  sizes(): { readonly [signal in Signal]: SignalSize } & {
    readonly profiles: SignalSize;
    readonly events: { readonly [pattern: string]: SignalSize };
    readonly metrics: { readonly [pattern: string]: SignalSize };
  };
  /**
   * This method gives the rows that the store deleted after it opened, for each signal, each event rule and each metric rule.
   * It gives the rows past the age and the rows past the size. It counts the deletes of each prune and of the size
   * check after each insert. The totals are in memory, thus they start at 0 when the store opens again.
   */
  deleted(): { readonly [signal in Signal]: SignalPrune } & {
    readonly profiles: SignalPrune;
    readonly events: { readonly [pattern: string]: SignalPrune };
    readonly metrics: { readonly [pattern: string]: SignalPrune };
  };
  /** This method gives the size of the file in bytes, without its write-ahead log. */
  fileBytes(): number;
  /** This method closes the connection, and it stops the worker of checkpoints and the thread of the log start. A second call does nothing. */
  close(): void;
  /** This promise resolves after the close, when the worker of checkpoints and the thread of the log start stopped, and they hold no file. */
  readonly closed: Promise<void>;
}

/** The options of `openStore` */
export interface StoreOptions {
  readonly rules?: RetentionRules | undefined;
  /** The upper limit of the sum of the sizes of the rules, in bytes. Default: `HARD_LIMIT_BYTES`, 1 GiB. */
  readonly limitBytes?: number | undefined;
  /** The most rows that one delete of the prune removes. The default is 5000. */
  readonly batch?: number | undefined;
  /** The clock of the times of a prune, in milliseconds. Only differences of its values count. The default is `performance.now`. */
  readonly clock?: (() => number) | undefined;
  /**
   * The place of the checkpoints of the write-ahead log. With `worker`, a worker thread copies the log into the file, and
   * no commit of the store does a checkpoint. Thus no delete of a prune holds the thread for the copy and its sync. The
   * default is `commit`. A store of `:memory:` has no log file, so it keeps `commit`.
   */
  readonly checkpoints?: "commit" | "worker" | undefined;
  /** The time between two rounds of the worker of checkpoints, in milliseconds. The default is `CHECKPOINT_EVERY_MS` of the SQLite package. */
  readonly checkpointEveryMs?: number | undefined;
  /**
   * The resource attributes that are labels of each PromQL series, for example `["host.name"]`. With them, two computers
   * with the same service have two series. The default is none: the labels are the service and the attributes of a point.
   */
  readonly resourceLabels?: readonly string[] | undefined;
}

/** This function gives the text of the end of a worker of checkpoints. */
const endText = (error: unknown): string => (error === undefined ? "the worker of checkpoints exited" : error instanceof Error ? error.message : String(error));

/** The rows of the first delete of a part with no measured cost, in a prune with a time budget */
export const FIRST_DELETE_ROWS = 64;

/** The pages of the first step of the page free, when the store has no measured cost of a page yet */
const FIRST_VACUUM_PAGES = 64;

/** The part of the budget that a delete plans to use. The rest is a margin for the error of the measured cost. */
const BUDGET_FILL = 0.8;

/** The weight of the newest measure in the moving mean of the cost of a row */
const COST_WEIGHT = 0.3;

/**
 * A delete of fewer rows than this count changes the measured cost only when the part has no measure. The fixed cost of
 * a transaction is a large part of a small delete, so its cost of a row is too high. The first delete of a prune has
 * this count of rows at least, so each part with rows past a limit gets a delete that measures its cost.
 */
const MEASURE_MIN_ROWS = 16;

/** This function gives the count of units that end in `leftMs` at `costMs` each, from 1 to `most`. */
const unitsIn = (leftMs: number, costMs: number | undefined, first: number, most: number): number => {
  if (costMs === undefined || !(costMs > 0)) return Math.max(1, Math.min(first, most));
  return Math.max(1, Math.min(most, Math.floor((leftMs * BUDGET_FILL) / costMs)));
};

/** This function adds one measure to a moving mean. */
const movingMean = (mean: number | undefined, value: number): number => (mean === undefined ? value : mean + COST_WEIGHT * (value - mean));

const textBytes = (text: string | null): number => (text === null ? 0 : Buffer.byteLength(text, "utf8"));

const contextBytes = (row: RowContext): number => (row.resource == null ? 0 : 8) + (row.scope == null ? 0 : 8);
const linkBytes = (link: SpanLinkRow, from: SpanRow): number =>
  ROW_OVERHEAD + idBytes(from.traceId) + idBytes(from.spanId) + idBytes(link.traceId) + idBytes(link.spanId) + textBytes(link.attributes);
const spanBytes = (row: SpanRow): number =>
  ROW_OVERHEAD +
  8 * 4 +
  idBytes(row.traceId) +
  idBytes(row.spanId) +
  idBytes(row.parentId) +
  textBytes(row.service) +
  textBytes(row.name) +
  textBytes(row.attributes) +
  contextBytes(row) +
  textBytes(row.statusMessage ?? null) +
  textBytes(row.events ?? null) +
  (row.links ?? []).reduce((sum, link) => sum + linkBytes(link, row), 0);
const logBytes = (row: LogRow): number =>
  ROW_OVERHEAD +
  8 * 2 +
  textBytes(row.service) +
  textBytes(row.body) +
  idBytes(row.traceId) +
  idBytes(row.spanId) +
  textBytes(row.attributes) +
  textBytes(row.eventName) +
  contextBytes(row);
const pointBytes = (row: PointRow): number =>
  ROW_OVERHEAD + 8 * 2 + textBytes(row.service) + textBytes(row.metric) + textBytes(row.attributes) + textBytes(row.histogram) + textBytes(row.unit ?? null) + textBytes(row.exemplars ?? null) + (row.startNs === undefined ? 0 : 8) + contextBytes(row);
/**
 * A sample counts its numbers, its times and the ids of its span, not the bytes of its stack. The table `stacks` keeps each stack once, and
 * a stack counts its own bytes (`stackBytes`) one time, in the size of the profiles.
 */
const sampleBytes = (row: SampleRow): number => ROW_OVERHEAD + 8 * 4 + textBytes(row.offsetsUs) + idBytes(row.span?.traceId ?? null) + idBytes(row.span?.spanId ?? null);
/**
 * A stack counts its frames, its id, its count of samples and its hash two times: one in the row and one in the unique
 * index of the hashes. The migration step of the stack bytes uses the same formula in SQL.
 */
const stackBytes = (stack: StackRow): number => ROW_OVERHEAD + 8 * 2 + 2 * textBytes(stack.hash) + textBytes(stack.frames);
const profileBytes = (row: ProfileRow): number =>
  ROW_OVERHEAD +
  8 * 3 +
  textBytes(row.profileId) +
  textBytes(row.service) +
  textBytes(row.sampleType) +
  textBytes(row.sampleUnit) +
  contextBytes(row) +
  row.samples.reduce((sum, sample) => sum + sampleBytes(sample), 0);

/** The name of the database in the spans of its statements (`db.namespace`): a name, not the path of the file */
const NAMESPACE = "otel-sink";

/**
 * This function opens the store at a path, or in memory at `:memory:`. It makes the folder and the tables when they are
 * not there. It throws when the rules have problems.
 *
 * Each statement and each transaction of the connection gets a CLIENT span of SQLite under the active span. A statement
 * that the store prepares at its open gets no span when the store opens before the SDK starts. The service starts the
 * SDK first. The queries prepare their statements at each call.
 */
export const openStore = (path: string, options: StoreOptions = {}): Store => {
  const given = options.rules ?? DEFAULT_RETENTION;
  const limitBytes = options.limitBytes ?? HARD_LIMIT_BYTES;
  if (!Number.isSafeInteger(limitBytes) || limitBytes <= 0) throw new RangeError(`limitBytes must be a positive whole number: ${limitBytes}`);
  const problems = retentionProblems(given, limitBytes);
  if (problems.length > 0) throw new RangeError(`the retention rules have problems: ${problems.join("; ")}`);
  const profileRule = profileRuleOf(given, limitBytes);
  const rules: RetentionRules = { ...given, profiles: profileRule };
  const batch = options.batch ?? 5000;
  if (!Number.isSafeInteger(batch) || batch < 1) throw new RangeError(`batch must be a whole number from 1: ${batch}`);
  const clock = options.clock ?? (() => performance.now());

  const db = openDatabase(path, { synchronous: "NORMAL", busyTimeoutMs: 5000, makeFolder: path !== ":memory:", trace: sqliteTrace({ namespace: NAMESPACE }) });
  try {
    // Only a file with no tables takes this pragma. Thus it must come before the first step of the schema.
    db.exec("PRAGMA auto_vacuum = INCREMENTAL");
    migrate(db, MIGRATIONS, { name: "otel-sink" });
    reassign(db, rules);
    reassignPoints(db, rules.metrics ?? []);
    setResourceLabels(db, options.resourceLabels ?? []);
  } catch (error) {
    db.close();
    throw error;
  }

  const insertSpan = db.prepare(
    `INSERT INTO spans (trace_id, span_id, parent_id, service, name, kind, start_ns, end_ns, status, attributes, resource_id, scope_id, status_message, events, bytes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertLink = db.prepare("INSERT OR IGNORE INTO span_links (trace_id, span_id, linked_trace_id, linked_span_id, attributes) VALUES (?, ?, ?, ?, ?)");
  const insertLog = db.prepare(`INSERT INTO logs (${LOG_FIELDS}, bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertEvent = db.prepare(`INSERT INTO events (${LOG_FIELDS}, rule, bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertPoint = db.prepare(
    "INSERT INTO points (time_ns, service, metric, attributes, value, histogram, unit, exemplars, start_ns, resource_id, scope_id, rule, bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const setNewest = db.prepare(
    "INSERT INTO service_newest (service, time_ns) VALUES (?, ?) ON CONFLICT (service) DO UPDATE SET time_ns = max(time_ns, excluded.time_ns)",
  );
  const insertProfile = db.prepare(
    `INSERT INTO profiles (profile_id, service, time_ns, duration_ns, sample_type, sample_unit, period, resource_id, scope_id, bytes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertSample = db.prepare("INSERT INTO samples (profile, stack_id, count, total, offsets_us, trace_id, span_id) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const addStack = db.prepare("INSERT INTO stacks (hash, frames, bytes) VALUES (?, ?, ?) ON CONFLICT (hash) DO NOTHING");
  const readStack = db.prepare("SELECT id FROM stacks WHERE hash = ?");
  const readSize = db.prepare("SELECT rows, bytes FROM sizes WHERE signal = ?");
  const addResource = db.prepare("INSERT INTO resources (hash, attributes) VALUES (?, ?) ON CONFLICT (hash) DO NOTHING");
  const readResource = db.prepare("SELECT id FROM resources WHERE hash = ?");
  const addScope = db.prepare("INSERT INTO scopes (name, version) VALUES (?, ?) ON CONFLICT (name, version) DO NOTHING");
  const readScope = db.prepare("SELECT id FROM scopes WHERE name = ? AND version = ?");
  const sweepResources = db.prepare("DELETE FROM resources WHERE refs <= 0");
  const sweepScopes = db.prepare("DELETE FROM scopes WHERE refs <= 0");
  const freePages = db.prepare("PRAGMA freelist_count");

  /**
   * This function gives the ids of the resource and the scope of each row, in the transaction of an insert. It adds a
   * resource or a scope that the store does not have. The ids of one insert stay in `known`, so each resource and each
   * scope costs one lookup for each insert, not one for each row.
   */
  const contextIds = (known: Map<string, number>) => {
    const idOf = (key: string, add: () => void, read: () => Record<string, unknown> | undefined): number => {
      const found = known.get(key);
      if (found !== undefined) return found;
      add();
      const id = Number(read()?.["id"]);
      known.set(key, id);
      return id;
    };
    const resourceId = (resource: ResourceRow | null | undefined): number | null =>
      resource == null
        ? null
        : idOf(
            `r:${resource.hash}`,
            () => addResource.run(resource.hash, resource.attributes),
            () => readResource.get(resource.hash),
          );
    const scopeId = (scope: ScopeRow | null | undefined): number | null =>
      scope == null
        ? null
        : idOf(
            `s:${scope.name}\u0000${scope.version}`,
            () => addScope.run(scope.name, scope.version),
            () => readScope.get(scope.name, scope.version),
          );
    return (row: RowContext): [number | null, number | null] => [resourceId(row.resource), scopeId(row.scope)];
  };

  /** A part of the store with its own rule: a signal, the events of one rule, or the points of one rule */
  interface Part {
    readonly deleteAged: StatementSync;
    readonly deleteOldest: StatementSync;
    /** The first parameters of the two deletes */
    readonly params: readonly string[];
    /** The key of its row in the table `sizes` */
    readonly sizeKey: string;
    readonly maxAgeMs: number;
    readonly maxBytes: number;
  }
  const metricRules = rules.metrics ?? [];
  const signalParts = Object.fromEntries(
    SIGNALS.map((signal): [Signal, Part] => {
      const time = TIME_COLUMN[signal];
      // With metric rules, the deletes of the points search the index of the rules. Thus they do not walk the points of
      // a rule, which can be the oldest rows of the table. With no metric rule, no point has a rule.
      const own = signal === "points" && metricRules.length > 0 ? "rule IS NULL" : undefined;
      return [
        signal,
        {
          deleteAged: db.prepare(`DELETE FROM ${signal} WHERE rowid IN (SELECT rowid FROM ${signal} WHERE ${own === undefined ? "" : `${own} AND `}${time} < ? ORDER BY ${time} LIMIT ?)`),
          deleteOldest: db.prepare(`DELETE FROM ${signal} WHERE rowid IN (SELECT rowid FROM ${signal}${own === undefined ? "" : ` WHERE ${own}`} ORDER BY ${time} LIMIT ?)`),
          params: [],
          sizeKey: signal,
          maxAgeMs: rules[signal].maxAgeMs,
          maxBytes: rules[signal].maxBytes,
        },
      ];
    }),
  ) as Record<Signal, Part>;
  const profilePart: Part = {
    deleteAged: db.prepare("DELETE FROM profiles WHERE id IN (SELECT id FROM profiles WHERE time_ns < ? ORDER BY time_ns LIMIT ?)"),
    deleteOldest: db.prepare("DELETE FROM profiles WHERE id IN (SELECT id FROM profiles ORDER BY time_ns LIMIT ?)"),
    params: [],
    sizeKey: "profiles",
    maxAgeMs: profileRule.maxAgeMs,
    maxBytes: profileRule.maxBytes,
  };
  /** This function gives a part for each rule of a table with the columns `rule` and `time_ns`, by the pattern of the rule. */
  const ruleParts = (table: "events" | "points", own: readonly (EventRule | MetricRule)[], sizeKeyOf: (pattern: string) => string): readonly (readonly [string, Part])[] => {
    if (own.length === 0) return [];
    const deleteAged = db.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE rule = ? AND time_ns < ? ORDER BY time_ns LIMIT ?)`);
    const deleteOldest = db.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE rule = ? ORDER BY time_ns LIMIT ?)`);
    return own.map(({ pattern, maxAgeMs, maxBytes }) => [pattern, { deleteAged, deleteOldest, params: [pattern], sizeKey: sizeKeyOf(pattern), maxAgeMs, maxBytes }]);
  };
  const eventParts = ruleParts("events", rules.events ?? [], eventSizeKey);
  const metricParts = ruleParts("points", metricRules, metricSizeKey);
  const eventPartOf = new Map(eventParts);
  const metricPartOf = new Map(metricParts);
  /** This function gives a value for each rule, by the pattern of the rule. */
  const byPattern = <T>(own: readonly (readonly [string, Part])[], value: (part: Part) => T): Record<string, T> => Object.fromEntries(own.map(([pattern, part]) => [pattern, value(part)]));

  const size = (key: string): SignalSize => {
    const row = readSize.get(key);
    return { rows: Number(row?.["rows"] ?? 0), bytes: Number(row?.["bytes"] ?? 0) };
  };

  /**
   * The budget of one prune. Each delete takes one unit of `left`. With a deadline, no delete starts after it, except
   * the first delete of the prune. `complete` is false when a prune stopped with work left.
   */
  interface Budget {
    left: number;
    /** The time on the clock after which no delete starts, or infinity */
    readonly deadline: number;
    /** The count of the deletes of the prune */
    deletes: number;
    complete: boolean;
    /** The longest step of each kind */
    readonly steps: { -readonly [kind in keyof PruneSteps]: number };
  }
  const noSteps = (): Budget["steps"] => ({ statement: 0, commit: 0, sweep: 0, vacuum: 0 });
  const unbounded = (): Budget => ({ left: Number.POSITIVE_INFINITY, deadline: Number.POSITIVE_INFINITY, deletes: 0, complete: true, steps: noSteps() });
  /** This function keeps the longest step of a kind. */
  const step = (budget: Budget, kind: keyof PruneSteps, ms: number): void => {
    if (ms > budget.steps[kind]) budget.steps[kind] = ms;
  };

  /** The measured cost of the delete of one row, by the key of the size row of each part, in milliseconds */
  const rowCosts = new Map<string, number>();
  /**
   * The keys of the parts whose cost a delete of `MEASURE_MIN_ROWS` rows or more measured. The cost of another part
   * comes from one small delete, so it holds the fixed cost of a transaction, or a stall of the disk or the kernel.
   */
  const soundCosts = new Set<string>();
  /** The measured cost of the free of one page, in milliseconds */
  let pageCost: number | undefined;

  /**
   * This function takes one delete of a part from the budget. It gives the most rows of the delete: all of `batch`, or
   * the rows that end in the time that is left. At a limit, it gives 0 and marks the prune as not complete. With a time
   * budget, a delete after the first starts only when the time that is left holds `MEASURE_MIN_ROWS` rows. Thus the end
   * of a budget is not a row of small deletes, each with the fixed cost of its transaction. The first delete of a prune
   * always has `MEASURE_MIN_ROWS` rows at least, so it measures the cost again. A cost that is too high thus cannot hold
   * each delete under that count with no end.
   */
  const take = (part: Part, budget: Budget): number => {
    let most = batch;
    if (budget.left > 0 && Number.isFinite(budget.deadline)) {
      const left = budget.deadline - clock();
      const cost = rowCosts.get(part.sizeKey);
      const least = Math.min(MEASURE_MIN_ROWS, batch);
      const fits = left > 0 && (cost === undefined || (left * BUDGET_FILL) / cost >= least);
      const rows = unitsIn(left, cost, FIRST_DELETE_ROWS, batch);
      most = budget.deletes === 0 ? Math.max(least, rows) : fits ? rows : 0;
    }
    if (budget.left <= 0 || most === 0) {
      budget.complete = false;
      return 0;
    }
    budget.left--;
    budget.deletes++;
    return most;
  };

  /**
   * This function runs one delete in its transaction, and adds its time to the measured cost of a row of the part. It
   * keeps the time of the statement and the time of the commit as two steps of the budget. A delete of
   * `MEASURE_MIN_ROWS` rows or more replaces a cost that only a small delete measured, and else it adds to the moving mean.
   */
  const timedDelete = (part: Part, budget: Budget, run: () => { changes: number | bigint }): number => {
    const start = clock();
    let ran = start;
    const changes = Number(
      transaction(db, () => {
        const result = run();
        ran = clock();
        return result;
      }).changes,
    );
    const end = clock();
    step(budget, "statement", ran - start);
    step(budget, "commit", end - ran);
    const ms = end - start;
    const known = rowCosts.get(part.sizeKey);
    if (changes >= MEASURE_MIN_ROWS) {
      rowCosts.set(part.sizeKey, soundCosts.has(part.sizeKey) ? movingMean(known, ms / changes) : ms / changes);
      soundCosts.add(part.sizeKey);
    } else if (changes > 0 && known === undefined) rowCosts.set(part.sizeKey, ms / changes);
    return changes;
  };

  /** The rows that the store deleted after it opened, by the key of the size row of each part */
  const totals = new Map<string, { aged: number; capped: number }>();
  /**
   * A delete can leave a resource or a scope that no row uses. The next prune deletes them. The first prune after the
   * open also sweeps, for a delete of an earlier process that stopped before its sweep. A stack needs no sweep: the
   * delete of its last sample deletes it in the same transaction, so the next read of the size has its bytes off.
   */
  let unusedContext = true;
  const count = (part: Part, reason: "aged" | "capped", rows: number): void => {
    if (rows === 0) return;
    const total = totals.get(part.sizeKey) ?? { aged: 0, capped: 0 };
    total[reason] += rows;
    totals.set(part.sizeKey, total);
    unusedContext = true;
  };
  const totalOf = (part: Part): SignalPrune => ({ aged: totals.get(part.sizeKey)?.aged ?? 0, capped: totals.get(part.sizeKey)?.capped ?? 0 });

  const age = (part: Part, nowMs: number, budget: Budget): number => {
    const cutoff = BigInt(Math.floor(nowMs - part.maxAgeMs)) * 1_000_000n;
    let deleted = 0;
    for (;;) {
      const most = take(part, budget);
      if (most === 0) return deleted;
      const changes = timedDelete(part, budget, () => part.deleteAged.run(...part.params, cutoff, most));
      count(part, "aged", changes);
      deleted += changes;
      if (changes < most) return deleted;
    }
  };

  const cap = (part: Part, budget: Budget): number => {
    let deleted = 0;
    for (;;) {
      const { rows, bytes } = size(part.sizeKey);
      const excess = bytes - part.maxBytes;
      if (excess <= 0 || rows === 0) return deleted;
      const most = take(part, budget);
      if (most === 0) return deleted;
      const oldest = Math.min(most, rows, Math.max(1, Math.ceil(excess / (bytes / rows))));
      const changes = timedDelete(part, budget, () => part.deleteOldest.run(...part.params, oldest));
      count(part, "capped", changes);
      deleted += changes;
    }
  };

  /**
   * This function frees the empty pages of the file. With no deadline, it frees each one. With a deadline, it frees the
   * pages in steps that end in the budget, and it leaves the rest to the next prune. The store uses an empty page again
   * before the file grows, so a page that waits costs no space.
   */
  const vacuum = (budget: Budget): void => {
    if (!Number.isFinite(budget.deadline)) {
      const start = clock();
      db.exec("PRAGMA incremental_vacuum");
      step(budget, "vacuum", clock() - start);
      return;
    }
    let before = Number.POSITIVE_INFINITY;
    for (;;) {
      const free = Number(freePages.get()?.["freelist_count"] ?? 0);
      const left = budget.deadline - clock();
      // A step that frees no page ends the loop, for example in a file with no incremental vacuum.
      if (free === 0 || free >= before || left <= 0) return;
      before = free;
      const pages = unitsIn(left, pageCost, FIRST_VACUUM_PAGES, free);
      const start = clock();
      db.exec(`PRAGMA incremental_vacuum(${pages})`);
      const ms = clock() - start;
      step(budget, "vacuum", ms);
      pageCost = movingMean(pageCost, ms / pages);
    }
  };

  /** The times of the prunes after the store opened */
  const stats = { prunes: 0, totalMs: 0, longestMs: 0, longestLogStartMs: 0, lastMs: 0, behind: false };

  /** Each part in the order of a prune: the signals, the profiles, the event rules, then the metric rules */
  const parts: readonly (readonly [string, Part])[] = [...SIGNALS.map((signal) => [signal, signalParts[signal]] as const), ["profiles", profilePart], ...eventParts, ...metricParts];
  /** The index of the part of the profiles in `parts`. The parts before it are the signals, and the parts after it the rules. */
  const PROFILE_INDEX = SIGNALS.length;
  /** The index of the first metric rule in `parts` */
  const METRIC_INDEX = PROFILE_INDEX + 1 + eventParts.length;
  /** The index of the part where the next prune starts: the part where the budget of the last prune ended */
  let cursor = 0;

  let closed = false;

  // The checkpoints of the log. The worker gets the absolute path, and it opens its own connection at each round.
  const checkpointing = { place: "commit" as CheckpointPlace, notes: { behind: 0, "caught-up": 0, slow: 0, fault: 0 }, lastNote: undefined as CheckpointNote | undefined, ended: undefined as string | undefined };
  const holds = { ends: { none: 0, "caught-up": 0, fault: 0, limit: 0, abort: 0 } as Record<HoldEnd, number>, ms: 0 };
  const everyMs = options.checkpointEveryMs ?? CHECKPOINT_EVERY_MS;
  // The path of the file in the outcomes of the worker: the worker writes "/" between the folders.
  const workerPath = resolve(path).replaceAll("\\", "/");
  // An older SQLite does a PASSIVE checkpoint for the mode NOOP, thus the store reads the counts only with the mode.
  const noop = hasNoopCheckpoint(db);
  const behind = (): number | undefined => {
    if (!noop || closed) return undefined;
    const counts = checkpoint(db, "NOOP");
    // A count of -1 comes from a checkpoint of the worker at the same time: the read gives no count.
    return counts.log < 0 || counts.checkpointed < 0 ? undefined : Math.max(0, counts.log - counts.checkpointed);
  };
  let worker: CheckpointWorker | undefined;
  let checkpointsReady = Promise.resolve();
  let markClosed = (): void => undefined;
  const closedPromise = new Promise<void>((resolveClosed) => {
    markClosed = resolveClosed;
  });
  const place: unknown = options.checkpoints ?? "commit";
  if (place !== "commit" && place !== "worker") {
    db.close();
    throw new RangeError(`The option checkpoints is commit or worker, not ${JSON.stringify(place)}.`);
  }
  if (!(everyMs > 0 && Number.isFinite(everyMs))) {
    db.close();
    throw new RangeError(`The option checkpointEveryMs is a finite number above 0, not ${everyMs}.`);
  }
  if (place === "worker" && path !== ":memory:") {
    checkpointing.place = "starting";
    const started = startCheckpointWorker({
      files: [resolve(path)],
      everyMs: options.checkpointEveryMs,
      // Each round of a hold and each pause of a prune step gives a span, a duration and a log record.
      telemetry: checkpointTelemetry(),
      onNote: (note) => {
        checkpointing.notes[note.kind]++;
        checkpointing.lastNote = note;
      },
      // A worker that ends with no stop, or does not start: the commits do the checkpoints again, so the log has a bound.
      onEnd: (error) => {
        if (closed || worker !== started) return;
        worker = undefined;
        setAutocheckpoint(db, DEFAULT_AUTOCHECKPOINT_PAGES);
        checkpointing.place = "commit";
        checkpointing.ended = endText(error);
      },
    });
    worker = started;
    checkpointsReady = started.ready.then(
      () => {
        if (closed || worker !== started) return;
        setAutocheckpoint(db, 0);
        checkpointing.place = "worker";
      },
      // A worker that does not start: the commits keep the checkpoints, because the store did not turn them off.
      (error: unknown) => {
        if (closed || worker !== started) return;
        worker = undefined;
        checkpointing.place = "commit";
        checkpointing.ended = endText(error);
      },
    );
  }

  /** The thread that starts the log before a prune. The first step with a worker of checkpoints makes it. */
  let logStarter: LogStarter | undefined;
  /** The write of the thread that runs now. It resolves also when the write fails. */
  let logStarting: Promise<void> | undefined;
  /**
   * This function does the smallest write that adds a page to the log (`log-start.ts`). When the worker copied the full
   * log, this write starts the log again. The thread does the write, so the sync of the header does not stop the event
   * loop. When the thread fails, the function does the same write on this thread. It gives the time of the write.
   */
  const startLog = async (starter: LogStarter): Promise<number> => {
    let start = clock();
    const started = starter.start();
    const settled = (): void => {
      logStarting = undefined;
    };
    logStarting = started.then(settled, settled);
    try {
      await started;
    } catch {
      start = clock();
      transaction(db, () => {
        db.exec(`PRAGMA user_version = ${Number(db.prepare("PRAGMA user_version").get()?.["user_version"] ?? 0)}`);
      });
    }
    const ms = clock() - start;
    stats.longestLogStartMs = Math.max(stats.longestLogStartMs, ms);
    return ms;
  };

  const store: Store = {
    db,
    rules,
    checkpointsReady,
    closed: closedPromise,
    insert(rows) {
      // The writes of an export make no span. Two sinks can send their own spans to each other, and a span for each
      // write then makes a new export for each export.
      context.with(suppressTracing(context.active()), () => {
        // The parts of the event rules and the metric rules that get a row
        const touched = new Set<Part | undefined>();
        transaction(db, () => {
          const ids = contextIds(new Map());
          const newest = new Map<string, bigint>();
          const sawRecord = (service: string, timeNs: bigint): void => {
            if (timeNs > (newest.get(service) ?? -1n)) newest.set(service, timeNs);
          };
          for (const r of rows.spans ?? []) {
            const [resourceId, scopeId] = ids(r);
            sawRecord(r.service, r.endNs);
            const [traceId, spanId] = [idValue(r.traceId), idValue(r.spanId)];
            insertSpan.run(
              traceId,
              spanId,
              idValue(r.parentId),
              r.service,
              r.name,
              r.kind,
              r.startNs,
              r.endNs,
              r.status,
              r.attributes,
              resourceId,
              scopeId,
              r.statusMessage ?? null,
              r.events ?? null,
              spanBytes(r),
            );
            for (const link of r.links ?? []) insertLink.run(traceId, spanId, idValue(link.traceId), idValue(link.spanId), link.attributes);
          }
          for (const r of rows.logs ?? []) {
            const rule = r.eventName === null ? undefined : eventRuleOf(rules.events ?? [], r.eventName);
            const [resourceId, scopeId] = ids(r);
            sawRecord(r.service, r.timeNs);
            if (rule === undefined) insertLog.run(r.timeNs, r.service, r.severity, r.body, idValue(r.traceId), idValue(r.spanId), r.attributes, r.eventName, resourceId, scopeId, logBytes(r));
            else {
              insertEvent.run(r.timeNs, r.service, r.severity, r.body, idValue(r.traceId), idValue(r.spanId), r.attributes, r.eventName, resourceId, scopeId, rule.pattern, logBytes(r));
              touched.add(eventPartOf.get(rule.pattern));
            }
          }
          for (const r of rows.points ?? []) {
            const [resourceId, scopeId] = ids(r);
            sawRecord(r.service, r.timeNs);
            const rule = metricRules.length === 0 ? undefined : metricRuleOf(metricRules, r.metric)?.pattern;
            insertPoint.run(r.timeNs, r.service, r.metric, r.attributes, r.value, r.histogram, r.unit ?? null, r.exemplars ?? null, r.startNs ?? null, resourceId, scopeId, rule ?? null, pointBytes(r));
            if (rule !== undefined) touched.add(metricPartOf.get(rule));
          }
          // The ids of the stacks of one insert stay in `stackIds`, so each stack costs one lookup for each insert
          const stackIds = new Map<string, number>();
          const stackId = (stack: StackRow): number => {
            const known = stackIds.get(stack.hash);
            if (known !== undefined) return known;
            addStack.run(stack.hash, stack.frames, stackBytes(stack));
            const id = Number(readStack.get(stack.hash)?.["id"]);
            stackIds.set(stack.hash, id);
            return id;
          };
          for (const r of rows.profiles ?? []) {
            const [resourceId, scopeId] = ids(r);
            sawRecord(r.service, r.timeNs);
            const profile = insertProfile.run(r.profileId, r.service, r.timeNs, r.durationNs, r.sampleType, r.sampleUnit, r.period, resourceId, scopeId, profileBytes(r)).lastInsertRowid;
            for (const sample of r.samples) insertSample.run(profile, stackId(sample.stack), sample.count, sample.total, sample.offsetsUs, idValue(sample.span?.traceId ?? null), idValue(sample.span?.spanId ?? null));
          }
          // A sender with a clock that is ahead gives a time in the future. The time of the insert is then the time of
          // the record. Else a service that stopped looks alive until that time.
          const arrivedNs = BigInt(Date.now()) * 1_000_000n;
          for (const [service, timeNs] of newest) setNewest.run(service, timeNs < arrivedNs ? timeNs : arrivedNs);
        });
        for (const signal of SIGNALS) if ((rows[signal]?.length ?? 0) > 0) cap(signalParts[signal], unbounded());
        if ((rows.profiles?.length ?? 0) > 0) cap(profilePart, unbounded());
        for (const part of touched) if (part !== undefined) cap(part, unbounded());
      });
    },
    async writable() {
      // A next write can start when the wait ends, so the method looks again.
      while (logStarting !== undefined) await logStarting;
    },
    prune(nowMs, limits = {}) {
      const { batches = Number.POSITIVE_INFINITY, budgetMs = Number.POSITIVE_INFINITY } = typeof limits === "number" ? { batches: limits } : limits;
      if (!(batches >= 1)) throw new RangeError(`batches must be 1 or more: ${batches}`);
      if (!(budgetMs > 0)) throw new RangeError(`budgetMs must be more than 0: ${budgetMs}`);
      const start = clock();
      const budget: Budget = { left: batches, deadline: start + budgetMs, deletes: 0, complete: true, steps: noSteps() };
      const none = (): SignalPrune => ({ aged: 0, capped: 0 });
      const result = { spans: none(), logs: none(), points: none() } as Record<Signal, SignalPrune>;
      let profiles = none();
      const events = byPattern(eventParts, none);
      const metrics = byPattern(metricParts, none);
      for (let step = 0; step < parts.length; step++) {
        const index = (cursor + step) % parts.length;
        const [key, part] = parts[index] as readonly [string, Part];
        const aged = age(part, nowMs, budget);
        const pruned = { aged, capped: cap(part, budget) };
        if (index < PROFILE_INDEX) result[key as Signal] = pruned;
        else if (index === PROFILE_INDEX) profiles = pruned;
        else if (index < METRIC_INDEX) events[key] = pruned;
        else metrics[key] = pruned;
        if (!budget.complete) {
          cursor = index;
          break;
        }
      }
      if (budget.complete) cursor = 0;
      // The resources and the scopes that no row uses: the triggers count the rows of each one. Each sweep reads its
      // whole table, so it runs only after a delete of rows.
      if (unusedContext) {
        const sweepStart = clock();
        transaction(db, () => {
          sweepResources.run();
          sweepScopes.run();
        });
        step(budget, "sweep", clock() - sweepStart);
        unusedContext = false;
      }
      const vacuumStart = clock();
      vacuum(budget);
      const end = clock();
      const vacuumMs = end - vacuumStart;
      const ms = end - start;
      stats.prunes++;
      stats.totalMs += ms;
      stats.longestMs = Math.max(stats.longestMs, ms);
      stats.lastMs = ms;
      stats.behind = !budget.complete;
      return { ...result, profiles, events, metrics, done: budget.complete, ms, deletes: budget.deletes, vacuumMs, steps: { ...budget.steps } };
    },
    checkpointStats() {
      return { ...checkpointing, notes: { ...checkpointing.notes }, holds: { ...holds.ends }, holdMs: holds.ms };
    },
    checkpointBehind: behind,
    async holdForCheckpoints({ maxMs = HOLD_MAX_MS, signal } = {}) {
      if (!(maxMs >= 0 && Number.isFinite(maxMs))) throw new RangeError(`maxMs must be a finite number of 0 or more: ${maxMs}`);
      // The hold waits on real timers, thus it measures its time on the real clock, not on the clock of the prunes.
      const start = performance.now();
      const end = (cause: HoldEnd): Hold => {
        const ms = performance.now() - start;
        holds.ends[cause]++;
        holds.ms += ms;
        return { ms, end: cause };
      };
      let rounds = 0;
      let nextRound = start;
      const look = async (): Promise<Hold | undefined> => {
        const current = worker;
        if (closed || current === undefined || checkpointing.place !== "worker") return end("none");
        if (signal?.aborted === true) return end("abort");
        if (performance.now() < nextRound) return undefined;
        let outcomes: readonly CheckpointOutcome[];
        try {
          outcomes = await current.round();
        } catch {
          // The worker ended. Its end gives the checkpoints to the commits again.
          return end("none");
        }
        // A file with no log file gets no checkpoint, and it has no page that waits for a copy.
        const outcome = outcomes.find((each) => each.path === workerPath);
        if (outcome === undefined) return end("caught-up");
        if (outcome.kind === "fault") return end("fault");
        if (outcome.log - outcome.checkpointed <= HOLD_PAGES) return end("caught-up");
        // A reader of the store stopped the copy at its snapshot. The next round copies past it when the read ends. An
        // abort ends the wait, and the next look ends the hold.
        const at = performance.now();
        if (at - start >= maxMs) return end("limit");
        // The last round is at the limit, so a hold does not end later than before.
        nextRound = Math.min(at + backoffDelay(HOLD_ROUNDS, ++rounds), start + maxMs);
        return undefined;
      };
      return lookUntil(look, { name: "otel-sink.hold", everyMs: HOLD_READ_MS, signal });
    },
    async pruneStep(nowMs, limits, { maxHoldMs, signal } = {}) {
      const current = checkpointing.place === "worker" ? worker : undefined;
      // The start of the thread is no part of the pause, and no part of the time of the write.
      const starter = current === undefined ? undefined : (logStarter ??= startLogStarter(resolve(path)));
      await starter?.ready.catch(() => undefined);
      // A worker that ended gives no pause. Then the commits do the checkpoints, and the prune goes on.
      await current?.pause().catch(() => undefined);
      let pruned: Pruned;
      let logStartMs = 0;
      try {
        if (starter !== undefined) {
          logStartMs = await startLog(starter);
          // The intake gets a turn between the sync of the log and the prune. The first wait ends in the check phase of this
          // turn of the event loop. The loop reads its sockets before the second one ends.
          await turn();
          await turn();
        }
        pruned = store.prune(nowMs, limits);
      } finally {
        current?.resume();
      }
      return { logStartMs, pruned, hold: pruned.done ? NO_HOLD : await store.holdForCheckpoints({ maxMs: maxHoldMs, signal }) };
    },
    pruneStats() {
      const costOf = (part: Part): number | undefined => rowCosts.get(part.sizeKey);
      return {
        ...stats,
        rowCostMs: {
          spans: costOf(signalParts.spans),
          logs: costOf(signalParts.logs),
          points: costOf(signalParts.points),
          profiles: costOf(profilePart),
          events: byPattern(eventParts, costOf),
          metrics: byPattern(metricParts, costOf),
        },
      };
    },
    sizes() {
      return {
        spans: size("spans"),
        logs: size("logs"),
        points: size("points"),
        profiles: size("profiles"),
        events: byPattern(eventParts, (part) => size(part.sizeKey)),
        metrics: byPattern(metricParts, (part) => size(part.sizeKey)),
      };
    },
    deleted() {
      return {
        spans: totalOf(signalParts.spans),
        logs: totalOf(signalParts.logs),
        points: totalOf(signalParts.points),
        profiles: totalOf(profilePart),
        events: byPattern(eventParts, totalOf),
        metrics: byPattern(metricParts, totalOf),
      };
    },
    fileBytes() {
      const pages = Number(db.prepare("PRAGMA page_count").get()?.["page_count"] ?? 0);
      const pageSize = Number(db.prepare("PRAGMA page_size").get()?.["page_size"] ?? 0);
      return pages * pageSize;
    },
    close() {
      if (closed) return;
      closed = true;
      // The stop does not wait for a checkpoint in progress. SQLite keeps the file good when a checkpoint stops.
      const stopping = [worker?.stop(), logStarter?.stop()];
      worker = undefined;
      logStarter = undefined;
      db.close();
      void Promise.allSettled(stopping).then(markClosed);
    },
  };
  return store;
};

/**
 * This function moves the log records to the table of their rule, after a change of the rules. An event of a rule that
 * is gone goes to its new rule or to the logs. An event in the logs whose name has a rule goes to the events of that
 * rule. Then it deletes the size rows of the rules with no events. It reads only the distinct event names.
 */
const reassign = (db: DatabaseSync, rules: RetentionRules): void => {
  const eventRules = rules.events ?? [];
  transaction(db, () => {
    for (const row of db.prepare("SELECT DISTINCT event_name AS name, rule FROM events").all()) {
      const name = String(row["name"]);
      const rule = String(row["rule"]);
      const wanted = eventRuleOf(eventRules, name)?.pattern;
      if (wanted === rule) continue;
      if (wanted !== undefined) {
        db.prepare("UPDATE events SET rule = ? WHERE event_name = ? AND rule = ?").run(wanted, name, rule);
        continue;
      }
      db.prepare(`INSERT INTO logs (${LOG_FIELDS}, bytes) SELECT ${LOG_FIELDS}, bytes FROM events WHERE event_name = ? AND rule = ?`).run(name, rule);
      db.prepare("DELETE FROM events WHERE event_name = ? AND rule = ?").run(name, rule);
    }
    for (const row of db.prepare("SELECT DISTINCT event_name AS name FROM logs WHERE event_name IS NOT NULL").all()) {
      const name = String(row["name"]);
      const rule = eventRuleOf(eventRules, name);
      if (rule === undefined) continue;
      db.prepare(`INSERT INTO events (${LOG_FIELDS}, rule, bytes) SELECT ${LOG_FIELDS}, ?, bytes FROM logs WHERE event_name = ?`).run(rule.pattern, name);
      db.prepare("DELETE FROM logs WHERE event_name = ?").run(name);
    }
    db.prepare("DELETE FROM sizes WHERE signal LIKE 'event:%' AND rows = 0").run();
  });
};

/**
 * This function gives each point the metric rule of its metric, after a change of the rules. It also makes the size row
 * of each rule, and it deletes the size rows of the rules that are gone.
 *
 * The index of the rules is in the file only with metric rules. Thus a store with no metric rule pays for no index at an
 * insert, and its open reads no point. All the points of one metric have the same rule, so the function reads one point
 * of each metric. It steps from one metric to the next in the index of the metrics.
 */
const reassignPoints = (db: DatabaseSync, rules: readonly MetricRule[]): void => {
  const indexed = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'points_rule_time'").get() !== undefined;
  if (!indexed && rules.length === 0) return;
  transaction(db, () => {
    const addSize = db.prepare("INSERT OR IGNORE INTO sizes (signal, rows, bytes) VALUES (?, 0, 0)");
    for (const { pattern } of rules) addSize.run(metricSizeKey(pattern));
    const metrics = db
      .prepare(
        `WITH RECURSIVE names (metric) AS (SELECT min(metric) FROM points UNION ALL SELECT (SELECT min(p.metric) FROM points p WHERE p.metric > names.metric) FROM names WHERE names.metric IS NOT NULL)
         SELECT metric, (SELECT p.rule FROM points p WHERE p.metric = names.metric LIMIT 1) AS rule FROM names WHERE metric IS NOT NULL`,
      )
      .all();
    const setRule = db.prepare("UPDATE points SET rule = ? WHERE metric = ?");
    for (const row of metrics) {
      const metric = String(row["metric"]);
      const wanted = metricRuleOf(rules, metric)?.pattern ?? null;
      if (wanted !== row["rule"]) setRule.run(wanted, metric);
    }
    const kept = new Set(rules.map(({ pattern }) => metricSizeKey(pattern)));
    const deleteSize = db.prepare("DELETE FROM sizes WHERE signal = ?");
    for (const row of db.prepare("SELECT signal FROM sizes WHERE signal LIKE 'metric:%'").all()) if (!kept.has(String(row["signal"]))) deleteSize.run(String(row["signal"]));
    // The index comes after the moves: one build of the index costs less than a change of it for each point.
    db.exec(rules.length === 0 ? "DROP INDEX points_rule_time" : "CREATE INDEX IF NOT EXISTS points_rule_time ON points (rule, time_ns)");
  });
};
