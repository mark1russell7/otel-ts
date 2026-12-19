import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts", "test/**/*.test.ts"],
    // The modules of @grafana import lodash by named exports. Vite transforms them, so Node.js reads them in a test.
    server: { deps: { inline: [/@grafana\//] } },
  },
});
