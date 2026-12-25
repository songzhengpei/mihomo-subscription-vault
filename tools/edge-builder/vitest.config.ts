import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Independent test config: it is rooted at tools/edge-builder, so it must not
// pick up the repository's root test/ suite.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  test: {
    globals: true,
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
});
