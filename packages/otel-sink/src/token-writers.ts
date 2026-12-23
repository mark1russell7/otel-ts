/**
 * The writers of a kind of record as data, for example the file of `SINK_NOTES` or `SINK_SILENCES`. The command
 * `otel-sink` has no code of a host, so it cannot take a request hook. This module makes that hook from a list of
 * principals. Each principal has the SHA-256 of its token, not the token, so the file holds no secret. A request gives
 * its token in the header `authorization: Bearer <token>`.
 */
import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Principal } from "@mark1russell7/service";
import { isRecord } from "@mark1russell7/optional/read";
import { sha256Hex } from "@mark1russell7/rigor-generators";
import { trace } from "@opentelemetry/api";

/** One principal that writes records of a kind */
export interface TokenWriterEntry<Action extends string> {
  /** The id of the principal. It is the author of each record that the principal adds. Two entries can have one id, for the change of a token. */
  readonly id: string;
  /** The SHA-256 of the token, as 64 hexadecimal digits in lower case. The token is a random text of 32 bytes or more. */
  readonly tokenSha256: string;
  /** The actions that the principal can do. The default is each action. */
  readonly actions?: readonly Action[] | undefined;
}

/** The writers of a kind of record as data */
export interface TokenWritersConfig<Action extends string> {
  readonly writers: readonly TokenWriterEntry<Action>[];
}

/** A kind of record that principals write */
export interface WriterKind<Action extends string> {
  /** The name of the records in an error, for example `notes` */
  readonly records: string;
  /** Each action of a write */
  readonly actions: readonly Action[];
  /** The span attribute that tells why the sink refused a write: `no_token`, `unknown_token` or `action` */
  readonly refusal: string;
}

/** The most characters of the id of a principal */
const MAX_ID = 128;

/** This function gives the problems of one writer. A problem never has the value of the hash. */
const writerProblems = (kind: WriterKind<string>, writer: unknown, at: string): string[] => {
  if (!isRecord(writer)) return [`${at} must be an object`];
  const problems: string[] = [];
  const { id, tokenSha256, actions } = writer;
  if (typeof id !== "string" || id.trim() === "" || id.length > MAX_ID) problems.push(`${at}: id must be a text of 1 to ${MAX_ID} characters`);
  if (typeof tokenSha256 !== "string" || !/^[0-9a-f]{64}$/.test(tokenSha256)) problems.push(`${at}: tokenSha256 must be the SHA-256 of the token, as 64 hexadecimal digits in lower case`);
  if (actions !== undefined && !(Array.isArray(actions) && actions.length > 0 && actions.every((action) => kind.actions.some((known) => known === action))))
    problems.push(`${at}: actions must be a list of ${kind.actions.join(", ")}`);
  if ("token" in writer) problems.push(`${at}: the file must not have the token, only its SHA-256`);
  return problems;
};

/** This function gives the problems of the writers of a kind. An empty list has no problem. */
export const tokenWritersProblems = (kind: WriterKind<string>, config: unknown): string[] => {
  if (!isRecord(config) || !Array.isArray(config["writers"]) || config["writers"].length === 0) return ["writers must be a list with one writer at least"];
  const writers: readonly unknown[] = config["writers"];
  const problems = writers.flatMap((writer, i) => writerProblems(kind, writer, `writers[${i}]`));
  if (problems.length > 0) return problems;
  const hashes = (writers as readonly TokenWriterEntry<string>[]).map((writer) => writer.tokenSha256);
  if (new Set(hashes).size < hashes.length) problems.push("two writers have the same tokenSha256");
  return problems;
};

/** This function throws a `RangeError` with each problem of the writers of a kind. */
const mustBeGood = (kind: WriterKind<string>, config: unknown): void => {
  const problems = tokenWritersProblems(kind, config);
  if (problems.length > 0) throw new RangeError(`the writers of the ${kind.records} have problems: ${problems.join("; ")}`);
};

/** This function gives the writers of a JSON text. It throws a `RangeError` with each problem. */
export const tokenWritersOf = <Action extends string>(kind: WriterKind<Action>, json: string): TokenWritersConfig<Action> => {
  const config = JSON.parse(json) as TokenWritersConfig<Action>;
  mustBeGood(kind, config);
  return config;
};

/** This function gives the token of the header `authorization`, or null when the request has no bearer token. */
const bearerOf = (req: IncomingMessage): string | null => /^Bearer +([^\s]+) *$/i.exec(req.headers.authorization ?? "")?.[1] ?? null;

/**
 * This function gives the request hook of a kind for a list of writers. A request with no token, with an unknown
 * token, or with an action that its principal cannot do gets 403. The hook compares the hash of the token with each
 * hash in constant time. The active span gets the cause of a refusal, and the reply does not have it.
 */
export const tokenWriter = <Action extends string>(kind: WriterKind<Action>, config: TokenWritersConfig<Action>): ((req: IncomingMessage, action: Action) => Principal | null) => {
  mustBeGood(kind, config);
  const writers = config.writers.map(({ id, tokenSha256, actions }) => ({ id, hash: Buffer.from(tokenSha256, "hex"), actions: new Set<Action>(actions ?? kind.actions) }));
  const refuse = (cause: "no_token" | "unknown_token" | "action"): null => {
    trace.getActiveSpan()?.setAttribute(kind.refusal, cause);
    return null;
  };
  return (req, action) => {
    const token = bearerOf(req);
    if (token === null) return refuse("no_token");
    const hash = Buffer.from(sha256Hex(token), "hex");
    let found: (typeof writers)[number] | undefined;
    // The loop reads each writer, so its time does not tell which one has the token.
    for (const writer of writers) if (timingSafeEqual(writer.hash, hash)) found = writer;
    if (found === undefined) return refuse("unknown_token");
    return found.actions.has(action) ? { id: found.id, via: "bearer" } : refuse("action");
  };
};
