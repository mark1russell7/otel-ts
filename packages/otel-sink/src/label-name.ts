/** The label name of an attribute key: each character that is not a letter, a digit or `_` becomes `_`, as in Loki */
export const labelNameOf = (key: string): string => key.replace(/[^A-Za-z0-9_]/g, "_");
