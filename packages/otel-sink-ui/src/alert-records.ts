/**
 * The entry `./alert-records`: the readers of the alert rules and of the coverage check of a sink, for a page that draws
 * its own view. It has no React and no element.
 *
 * - `readAlerts` reads the answer of the route `alerts`: the rules with the state of each instance, the silences and the
 *   contact points. `readAlertChanges` reads the history of the states from the route `events`.
 * - `readCoverageRecord` reads the answer of the route `coverage/floors`: the newest check of the floors of the context
 *   keys, of the budgets of the series and of the limits of the telemetry.
 * - Each reader leaves out a row that it cannot read. The field `unread` counts the rules, the instances and the rows of
 *   the check. It does not count a silence, a contact point or a change. An answer of another shape gives undefined.
 */
export * from "./alerts.ts";
export * from "./coverage.ts";
