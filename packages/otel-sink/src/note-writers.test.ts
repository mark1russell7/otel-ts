// The writers of the notes of the command otel-sink: the file of SINK_NOTES, the check of the bearer token, the span of
// a refusal, and the command itself as a process.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startNodeContext } from "@mark1russell7/otel-ts/node/context";
import { sha256Hex } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { embeddedProcess, localDev } from "@mark1russell7/service";
import { SpanKind } from "@opentelemetry/api";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";
import { freePort } from "./fixtures.test-util.ts";
import { declare, NOTE_REFUSAL_ATTRIBUTE, noteWritersOf, noteWritersProblems, tokenNoteWriter, type NoteWritersConfig } from "./index.ts";

const ANA = "ana-token-of-the-test";
const BOT = "bot-token-of-the-test";
const CONFIG: NoteWritersConfig = {
  writers: [
    { id: "ana", tokenSha256: sha256Hex(ANA) },
    { id: "deploy-bot", tokenSha256: sha256Hex(BOT), actions: ["add"] },
  ],
};
const NOW = Date.UTC(2026, 11, 22, 12);
const request = (authorization?: string): IncomingMessage => ({ headers: authorization === undefined ? {} : { authorization } }) as IncomingMessage;

describe("the file of the writers of the notes", () => {
  it("reads a good file, and names each problem of a bad one", () => {
    expect(noteWritersOf(JSON.stringify(CONFIG))).toEqual(CONFIG);
    expect(noteWritersProblems({})).toEqual(["writers must be a list with one writer at least"]);
    expect(noteWritersProblems({ writers: [] })).toHaveLength(1);
    expect(noteWritersProblems({ writers: [1, { id: " ", tokenSha256: "ab", actions: ["read"] }] })).toEqual([
      "writers[0] must be an object",
      "writers[1]: id must be a text of 1 to 128 characters",
      "writers[1]: tokenSha256 must be the SHA-256 of the token, as 64 hexadecimal digits in lower case",
      "writers[1]: actions must be a list of add, change, delete",
    ]);
    expect(noteWritersProblems({ writers: [CONFIG.writers[0], { ...CONFIG.writers[0], id: "eve" }] })).toEqual(["two writers have the same tokenSha256"]);
  });

  it("refuses a file with a token, and its error has no part of the token", () => {
    const read = (): unknown => noteWritersOf(JSON.stringify({ writers: [{ id: "ana", tokenSha256: ANA, token: ANA }] }));
    expect(read).toThrow(RangeError);
    expect(read).toThrow(/must not have the token/);
    expect(read).not.toThrow(new RegExp(ANA));
    expect(() => tokenNoteWriter({ writers: [] })).toThrow(RangeError);
  });
});

describe("the hook of the bearer tokens", () => {
  const writer = tokenNoteWriter(CONFIG);

  it("gives the principal of a token, for the actions of that principal", () => {
    for (const action of ["add", "change", "delete"] as const) expect(writer(request(`Bearer ${ANA}`), action)).toEqual({ id: "ana", via: "bearer" });
    expect(writer(request(`bearer  ${BOT}`), "add")).toEqual({ id: "deploy-bot", via: "bearer" });
    expect(writer(request(`Bearer ${BOT}`), "change")).toBeNull();
    expect(writer(request(`Bearer ${BOT}`), "delete")).toBeNull();
  });

  it("refuses a request with no token, another scheme, another token or the hash as the token", () => {
    for (const header of [undefined, "", "Bearer", "Bearer ", `Basic ${ANA}`, ANA, `Bearer ${ANA}x`, `Bearer ${ANA} ${ANA}`, `Bearer ${sha256Hex(ANA)}`]) expect(writer(request(header), "add"), String(header)).toBeNull();
  });
});

describe("the telemetry of a write of a note", () => {
  it("puts the action, the principal and the cause of a refusal on the span of the request, and no token", async () => {
    const capture = captureTelemetry({ sdk: "external" });
    const telemetry = startNodeContext({ serviceName: "otel-sink", env: {}, spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })] });
    const port = await freePort();
    const life = await declare({ port, probePort: await freePort(), profile: localDev, path: ":memory:", now: () => NOW, noteWriter: tokenNoteWriter(CONFIG) }).run({ process: embeddedProcess() });
    try {
      const send = async (method: string, id: string, token?: string): Promise<number> => {
        const answer = await fetch(`http://127.0.0.1:${String(port)}/api/annotations${id}`, {
          method,
          headers: { ...(token === undefined ? {} : { authorization: `Bearer ${token}` }), "content-type": "application/json" },
          ...(method === "POST" ? { body: JSON.stringify({ time: NOW, text: "x" }) } : {}),
        });
        return answer.status;
      };
      expect(await send("POST", "", BOT)).toBe(200);
      expect(await send("DELETE", "/1", BOT)).toBe(403);
      expect(await send("POST", "")).toBe(403);
      expect(await send("POST", "", "guess-of-a-token")).toBe(403);
      const spans = (await capture.spans()).filter((span) => span.kind === SpanKind.SERVER);
      expect(spans.map((span) => [span.attributes["otel_sink.annotation.action"], span.attributes["enduser.id"], span.attributes[NOTE_REFUSAL_ATTRIBUTE]])).toEqual([
        ["add", "deploy-bot", undefined],
        ["delete", undefined, "action"],
        ["add", undefined, "no_token"],
        ["add", undefined, "unknown_token"],
      ]);
      const written = JSON.stringify(spans.map((span) => [span.name, span.attributes, span.events]));
      for (const secret of [BOT, sha256Hex(BOT), "guess-of-a-token"]) expect(written).not.toContain(secret);
    } finally {
      await life.shutdown("the test ended");
      await telemetry.shutdown();
    }
  });
});

/** This function starts the command `otel-sink` with its files in `folder`, and waits until its API answers. */
const startCommand = async (folder: string, port: number, env: Readonly<Record<string, string>>): Promise<ChildProcess> => {
  const child = spawn(process.execPath, [fileURLToPath(new URL("./main.ts", import.meta.url))], {
    env: { PATH: process.env["PATH"] ?? "", HOME: folder, USERPROFILE: folder, XDG_STATE_HOME: folder, SINK_DB: join(folder, "sink.db"), PORT: String(port), PROBE_PORT: String(await freePort()), ...env },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let text = "";
  child.stderr?.setEncoding("utf8").on("data", (part: string) => (text += part));
  for (let i = 0; i < 200 && child.exitCode === null; i++) {
    const up = await fetch(`http://127.0.0.1:${String(port)}/api/health`).then(
      (answer) => answer.ok,
      () => false,
    );
    if (up) return child;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  child.kill("SIGKILL");
  throw new Error(`the sink did not start: ${text}`);
};

describe("the command otel-sink with SINK_NOTES", () => {
  it("takes a note of a writer of the file, and refuses the others", { timeout: 60_000 }, async () => {
    const folder = mkdtempSync(join(tmpdir(), "otel-sink-notes-"));
    const file = join(folder, "notes.json");
    writeFileSync(file, JSON.stringify(CONFIG));
    const port = await freePort();
    const base = `http://127.0.0.1:${String(port)}/api/annotations`;
    let child: ChildProcess | undefined;
    try {
      child = await startCommand(folder, port, { SINK_NOTES: file });
      const add = (headers: Readonly<Record<string, string>>): Promise<Response> =>
        fetch(base, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ time: NOW, text: "a deploy", login: "mallory" }) });
      expect((await add({})).status).toBe(403);
      expect((await add({ authorization: `Bearer ${ANA}` })).status).toBe(200);
      const notes = (await (await fetch(`${base}?from=${String(NOW - 1000)}&to=${String(NOW + 1000)}`)).json()) as { text: string; login: string }[];
      expect(notes.map(({ text, login }) => [text, login])).toEqual([["a deploy", "ana"]]);
    } finally {
      if (child !== undefined && child.exitCode === null) {
        const ended = new Promise((resolve) => child?.once("exit", resolve));
        child.kill("SIGTERM");
        await ended;
      }
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("does not start with a bad file", { timeout: 60_000 }, async () => {
    const folder = mkdtempSync(join(tmpdir(), "otel-sink-notes-"));
    const file = join(folder, "notes.json");
    writeFileSync(file, JSON.stringify({ writers: [{ id: "ana", tokenSha256: "short" }] }));
    // A sink that starts by mistake stops with the test.
    const started = startCommand(folder, await freePort(), { SINK_NOTES: file });
    try {
      await expect(started).rejects.toThrow(/the writers of the notes have problems/);
    } finally {
      await started.then((child) => child.kill("SIGKILL")).catch(() => false);
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
