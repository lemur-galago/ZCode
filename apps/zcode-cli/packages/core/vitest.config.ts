import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The files of the common config of apps/zcode-cli as they apply to this package: the tests
    // under test/ and tests/. The default patterns of vitest would add the *.test.ts files that
    // lie under src/, and they have never run in this suite.
    include: ["test/**/*.test.ts", "tests/**/*.test.ts"],
    // Local patch (test-home-isolation): a temporary home directory, see tests/setup/temp-home.ts.
    setupFiles: ["./tests/setup/temp-home.ts"],
  },
});
