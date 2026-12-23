/**
 * A module for `node --import`: the program then writes one line to its standard error for each server that listens.
 * The line has the number of the server in the order of the listens, and its port. The program itself does not change.
 */
import { watchListens } from "./listens.test-util.ts";

let count = 0;
watchListens((port) => {
  count += 1;
  process.stderr.write(`server ${String(count)} listens on the port ${String(port)}\n`);
});
