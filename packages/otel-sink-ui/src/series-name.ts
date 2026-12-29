/**
 * This function gives the name of a series in a panel: the values of its labels other than the metric name, in the
 * order of the label names, for example `checkout, old_space`. A series with only a metric name is that name, and a
 * series with no label is `value`. The full name in the form of PromQL is `promqlSeriesName`.
 */
export const panelSeriesName = (labels: Readonly<Record<string, string>>): string => {
  const { __name__: name, ...rest } = labels;
  const keys = Object.keys(rest).sort();
  if (keys.length === 0) return name ?? "value";
  return keys.map((key) => rest[key] ?? "").join(", ");
};
