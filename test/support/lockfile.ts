/**
 * This function gives the dependencies of each package of a `pnpm-lock.yaml`, by its name and version. The peers of a
 * version are not part of it. A lockfile of pnpm 12 has two documents, and the last one is of the project.
 *
 * The function reads only the section `snapshots`, line by line: this repository has no YAML parser of its own.
 */
export function lockedDependencies(lockfile: string): ReadonlyMap<string, readonly string[]> {
  const project = lockfile.split(/^---$/m).at(-1) ?? "";
  const snapshots = project.split(/^snapshots:$/m)[1];
  if (snapshots === undefined) throw new RangeError("the lockfile has no section snapshots");
  const packages = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of snapshots.split("\n")) {
    const name = /^ {2}'?(@?[^@'(\s]+@[^'(\s]+?)(?:\(.*)?'?:(?: \{\})?$/.exec(line)?.[1];
    if (name !== undefined) {
      // Two copies of a package with other peers are one entry
      current = packages.get(name) ?? [];
      packages.set(name, current);
      continue;
    }
    const dependency = /^ {6}'?([^':\s]+)'?: ([^(\s]+)/.exec(line);
    if (dependency !== null) current?.push(`${dependency[1]}@${dependency[2]}`);
  }
  return packages;
}

/**
 * This function tells if a package belongs to the line 2 of the OpenTelemetry SDK. The stable packages of the line have
 * the versions 2.x, and the experimental ones have 0.200 to 0.299. The line 3 has 3.x and 0.300 or more.
 */
export const isSdk2 = (id: string): boolean => /^@opentelemetry\/[^@]+@(?:2\.|0\.2\d\d\.)/.test(id);

/** This function gives each edge from a package outside the line 2 of the SDK to a package of the line 2, as `from -> to`. */
export const sdk2Entries = (lockfile: string): string[] =>
  [...lockedDependencies(lockfile)].flatMap(([from, to]) => (isSdk2(from) ? [] : [...new Set(to)].filter(isSdk2).map((id) => `${from} -> ${id}`))).toSorted();
