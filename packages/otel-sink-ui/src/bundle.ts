/**
 * The entry of the browser bundle: one ES module with React, @grafana/ui and the views, for a page with no bundler.
 * A page imports `mount` from it and gives its own query function. The component records of the entry `./catalog` name
 * the functions `mountSinkLogs`, `mountSinkTraces`, `mountSinkMetrics`, `mountSinkProfiles` and `mountSinkAlerts` of
 * this module.
 */
// Grafana loads each icon from `<build path>img/icons/`. The build copies the icons next to the bundle, so the build
// path is the folder of the bundle, unless the page set it before.
const page = globalThis as { __grafana_build_path__?: string };
page.__grafana_build_path__ ??= new URL("./", import.meta.url).href;

export { mount, type MountOptions } from "./mount.tsx";
export { mountSinkAlerts, mountSinkLogs, mountSinkMetrics, mountSinkProfiles, mountSinkTraces, type SinkMount, type SinkMountInput, type SinkMounted } from "./catalog/mount.tsx";
export { sampleQuery } from "./sample.ts";
export { logParams, readLogs, readServices, serviceParams } from "./model.ts";
export { linkSearch, readLink, withLink, type PaneLink, type ViewLink } from "./link.ts";
export { DashboardPage, mount as mountDashboard, type DashboardMountOptions } from "./dashboards.tsx";
export { sampleDashboard, sampleDashboards } from "./sample-dashboard.ts";
