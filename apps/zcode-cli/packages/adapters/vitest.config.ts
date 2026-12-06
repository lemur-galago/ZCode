import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Local patch (windows-workspace-tests): the suite is bound by the disk, not by the cores. With
    // a worker per core every test that opens storage or seeds plugins waits behind the others -
    // tens of seconds where alone it takes a few - and the default five seconds fail a large part
    // of the suite. Four workers take the same wall-clock time, and the timeouts leave room for a
    // cold seed of the plugins, which alone costs seconds on such a host.
    ...(process.platform === "win32" ? { hookTimeout: 30_000, maxWorkers: 4, testTimeout: 30_000 } : {}),
    // Local patch (test-home-isolation): a temporary home directory, see tests/setup/temp-home.ts.
    setupFiles: ["./tests/setup/temp-home.ts"],
  },
});
