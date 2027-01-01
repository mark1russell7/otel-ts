/**
 * This file is the command `otel-sink check`. It checks the retention rules of a host before a restart of the sink. The sink
 * reads its rules only at its start, and it stops when they have a problem. The check uses the functions of that start
 * (`checkRetention`), and it opens no store and no port.
 *
 * With the env file of the user service, the check has the settings of the next start: `SINK_RETENTION` names the rules
 * file, and `SINK_LIMIT_BYTES` gives the limit of the sum of the sizes. The file replaces the variables of the environment,
 * as at the start of the sink by its supervisor.
 */
import { parseArgs } from "node:util";
import type { HostPorts } from "@mark1russell7/service/host";
import { parseEnvFile } from "@mark1russell7/service/host";
import { errorMessage } from "@mark1russell7/text";
import type { Printer } from "@mark1russell7/text/print";
import { HARD_LIMIT_BYTES, checkRetention, limitBytesOf, type RetentionCheck } from "./retention.ts";

/** This text tells the form of the command. */
export const CHECK_USAGE = "otel-sink check [<rules file>] [--env-file <path>]";

/** The words of the command: the rules file and the env file */
interface CheckWords {
  readonly file: string | undefined;
  readonly envFile: string | undefined;
}

/** This function reads the words of the command. It throws on an option that is not known and on a second file. */
const wordsOf = (words: readonly string[]): CheckWords => {
  const { values, positionals } = parseArgs({ args: [...words], options: { "env-file": { type: "string" } }, allowPositionals: true, strict: true });
  if (positionals.length > 1) throw new RangeError(`the check takes one rules file, not ${positionals.length}`);
  return { file: positionals[0], envFile: values["env-file"] };
};

/** This function gives a problem as a check, for a setting or a file that the start of the sink also refuses. */
const refused = (problem: string): RetentionCheck => ({ problems: [problem] });

/**
 * This function does the command: it writes each problem on its own line.
 * @param words - The words after `check`.
 * @param ports - The host: its files and its environment.
 * @param printer - The printer of the command.
 * @returns The exit code: 0 for rules that the sink accepts, 1 for rules with problems, 2 for words that are not known.
 */
export const checkCommand = async (words: readonly string[], ports: Pick<HostPorts, "files" | "env">, printer: Printer): Promise<number> => {
  let given: CheckWords;
  try {
    given = wordsOf(words);
  } catch (error) {
    printer.status("fail", `${errorMessage(error)}. Usage: ${CHECK_USAGE}`);
    return 2;
  }
  // A read of a folder, or of a file with no permission, throws. A file that does not exist gives null.
  const read = async (path: string): Promise<string> => {
    const text = await ports.files.read(path).catch((error: unknown) => {
      throw new Error(`the file ${path} cannot be read: ${errorMessage(error)}`);
    });
    if (text === null) throw new Error(`the file ${path} does not exist`);
    return text;
  };
  let file = given.file;
  let limitBytes = HARD_LIMIT_BYTES;
  let check: RetentionCheck;
  try {
    const settings = given.envFile === undefined ? undefined : parseEnvFile(await read(given.envFile));
    // The parser skips a bad line. The setting of that line is then not known, so the check cannot say that the rules are good.
    if (settings !== undefined && settings.problems.length > 0) throw new Error(`the env file ${given.envFile} has bad lines: ${settings.problems.join("; ")}`);
    const env = { ...ports.env, ...settings?.env };
    limitBytes = limitBytesOf(env["SINK_LIMIT_BYTES"]);
    file ??= env["SINK_RETENTION"] === "" ? undefined : env["SINK_RETENTION"];
    check = checkRetention(file === undefined ? undefined : await read(file), limitBytes);
  } catch (error) {
    check = refused(errorMessage(error));
  }
  const name = file ?? "the default rules";
  for (const problem of check.problems) printer.status("fail", `${name}: ${problem}`);
  if (check.problems.length > 0) return 1;
  printer.status("ok", `${name}: the rules are good. The sum of maxBytes is ${check.bytes} of ${limitBytes} bytes.`);
  return 0;
};
