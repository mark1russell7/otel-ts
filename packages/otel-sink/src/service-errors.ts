/**
 * The errors of the services that the command `otel-sink` runs: the sink and its supervisor.
 *
 * `run()` of `@mark1russell7/service` does not throw when the service fails. It keeps the errors as texts, and the process
 * ends with the code 1. Without this file, the command then ends with no text, for example when its port is taken.
 */
import { reportError } from "@mark1russell7/otel-ts/error";
import { runInLinkedSpan } from "@mark1russell7/otel-ts/spans";
import type { Recorder } from "@mark1russell7/service";
import type { Printer } from "@mark1russell7/text/print";
import { redactHomeFolders } from "@mark1russell7/text/redact";

/** An absolute path in quotation marks, as in the errors of Node.js. It can have spaces. */
const QUOTED_PATH = /(['"`])((?:file:\/\/)?(?:[A-Za-z]:)?[\\/][^'"`]*)\1/g;

/** An absolute path with no quotation marks. It ends at a space. The path of an HTTP address is not one. */
const BARE_PATH = /(?<![\w:/.\\~])(?:file:\/\/)?(?:[A-Za-z]:)?[\\/][^\s'"`,;]+/g;

/** This function gives the last name of a path. */
const lastName = (path: string): string => path.split(/[\\/]+/).findLast((name) => name !== "") ?? path;

/**
 * This function gives the text of an error as one line, with the last name of each absolute path in place of the path.
 * The full path tells the folders of the computer and the name of its user.
 * @param text - The text of the error.
 * @returns The line.
 */
export const causeLine = (text: string): string =>
  redactHomeFolders(text)
    .replace(QUOTED_PATH, (_, mark: string, path: string) => `${mark}${lastName(path)}${mark}`)
    .replace(BARE_PATH, lastName)
    .replace(/\s+/g, " ")
    .trim();

/**
 * This function gives the recorder of `run()` that reports each error of the service at the time of the error. The printer
 * gets one line for the person. The log gets one error record, in a new trace with one failed span. The redaction of the
 * printer and of the error record removes the secrets.
 * @param printer - The printer of the command. The line goes to its standard error.
 * @returns The recorder.
 */
export const serviceErrors =
  (printer: Printer): Recorder =>
  ({ machine, on, instance, detail }) => {
    // The lifecycle gives each error one time as this event. The event "startup.fail" has the same cause again.
    if (machine !== "exit" || on !== "error") return;
    const cause = causeLine(detail ?? "the service failed");
    printer.status("fail", `${instance}: ${cause}`);
    runInLinkedSpan("otel_sink.service.error", [], () => reportError(new Error(cause), { logger: "@mark1russell7/otel-sink" }));
  };
