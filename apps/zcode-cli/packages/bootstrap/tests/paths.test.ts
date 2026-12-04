import { describe, expect, it } from "vitest";
import { join, resolve, sep } from "node:path";
import { getModelIoDir, getProjectMemoryRoot } from "../src/app/paths.js";

// The native separator as a regular expression: "/" needs no escaping, "\" does.
const separatorPattern = sep.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

describe("getProjectMemoryRoot", () => {
  it("uses an opaque workspace identity and the canonical memory suffix", () => {
    const first = getProjectMemoryRoot(
      "/tmp/zcode-cli",
      "/workspace/first",
      "  remote:ssh:host:/workspace/app  ",
    );
    const second = getProjectMemoryRoot(
      "/tmp/zcode-cli",
      "/workspace/second",
      "remote:ssh:host:/workspace/app",
    );

    // Local patch (windows-workspace-tests): the suffix is appended to the storage root with
    // the host path API, so the separator of the result is the host's and the expectation
    // is joined rather than spelled out with forward slashes.
    expect(first).toBe(
      join("/tmp/zcode-cli", "memories", "projects", "project-dce7d1610bbf24dd", "memory"),
    );
    expect(second).toBe(first);
  });

  it("normalizes the workspace path only when identity is absent", () => {
    const relativeRoot = getProjectMemoryRoot("/tmp/zcode-cli", ".");
    const absoluteRoot = getProjectMemoryRoot("/tmp/zcode-cli", resolve("."));
    const blankIdentityRoot = getProjectMemoryRoot("/tmp/zcode-cli", ".", "   ");

    expect(relativeRoot).toBe(absoluteRoot);
    expect(blankIdentityRoot).toBe(absoluteRoot);
    // Local patch (windows-workspace-tests): the suffix is separated natively, so the
    // pattern is built from the native separator.
    expect(relativeRoot).toMatch(
      new RegExp(
        `${separatorPattern}memories${separatorPattern}projects${separatorPattern}.+${separatorPattern}memory$`,
      ),
    );
  });
});

describe("getModelIoDir", () => {
  it("derives debug and rollout from the configured CLI storage root", () => {
    // Local patch (windows-workspace-tests): the directory is joined to the storage root
    // with the host path API, so the separator of the result is the host's and the
    // expectation is joined rather than spelled out with forward slashes.
    expect(getModelIoDir("/custom/storage/cli", true)).toBe(join("/custom/storage/cli", "debug"));
    expect(getModelIoDir("/custom/storage/cli", false)).toBe(join("/custom/storage/cli", "rollout"));
  });
});
