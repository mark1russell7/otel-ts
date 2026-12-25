import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts", "test/**/*.test.ts"],
    // The setup fails a file that leaves a React root open, and it keeps the icons of @grafana/ui off the network.
    setupFiles: ["test/react-roots.ts"],
    // The ES modules of @grafana import names of the CommonJS lodash. Vite transforms them, so a UI test can load them.
    server: { deps: { inline: [/@grafana\//] } },
  },
});
