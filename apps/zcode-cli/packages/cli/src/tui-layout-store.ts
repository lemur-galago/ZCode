import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { getDefaultConfigPath } from "@zcode/adapters/config";
import type { TuiLayout, TuiReadLayout, TuiWriteLayout } from "@zcode/tui";
import type { RunDependencies } from "./cli-types.js";

// Local patch (composer-mouse-resize): the size the user dragged the composer
// frame to is kept between runs. It lives in a small file of its own next to
// the user config - the layout of a TUI is not a setting of the config
// schema - and nothing of it is read before the TUI asks.
// Local patch (sidebar-mouse-resize): the width the user dragged the edge of
// the sidebar to is kept in the same file.

export const TUI_LAYOUT_FILE_NAME = "tui-layout.json";

/** The layout a file's text holds: undefined when the text is no JSON object. */
export function parseTuiLayout(text: string): TuiLayout | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const { composerRows, sidebarWidth } = parsed as Record<string, unknown>;
  const layout: TuiLayout = {};
  if (isCount(composerRows)) layout.composerRows = Math.max(0, Math.floor(composerRows));
  // Local patch (sidebar-mouse-resize).
  if (isCount(sidebarWidth)) layout.sidebarWidth = Math.max(0, Math.floor(sidebarWidth));
  return layout;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

type TuiLayoutPathDependencies = Pick<
  RunDependencies,
  "skipUserConfig" | "tuiLayoutPath" | "userConfigPath"
>;

/**
 * Where the layout of the TUI is kept: the file the embedder names, else one
 * next to the user config. Undefined for a run that must leave the files of
 * the user alone - a test or an embedder that skips the user config and names
 * no file of its own.
 */
export function resolveTuiLayoutPath(deps: TuiLayoutPathDependencies = {}): string | undefined {
  if (deps.tuiLayoutPath) return deps.tuiLayoutPath;
  if (deps.skipUserConfig) return undefined;
  return join(dirname(deps.userConfigPath ?? getDefaultConfigPath()), TUI_LAYOUT_FILE_NAME);
}

export function createTuiLayoutStore(options: { filePath?: string } = {}): {
  read: TuiReadLayout;
  write: TuiWriteLayout;
} {
  const { filePath } = options;
  return {
    read: async () => {
      // Nothing stored yet, or nothing that can be read: the stock layout.
      if (!filePath) return undefined;
      try {
        return parseTuiLayout(await readFile(filePath, "utf8"));
      } catch {
        return undefined;
      }
    },
    write: async (layout) => {
      if (!filePath) return;
      // What the file holds today stays; a text that is no object is replaced.
      const current = await readFile(filePath, "utf8").catch(() => undefined);
      const held = current === undefined ? undefined : parseHeldObject(current);
      const next = { ...held, ...parseTuiLayout(JSON.stringify(layout)) };
      const temporary = `${filePath}.${process.pid}.tmp`;
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, "utf8");
      // Renamed into place, the file is never read half written.
      await rename(temporary, filePath);
    },
  };
}

/** Every key of a JSON object text, known ones and others alike. */
function parseHeldObject(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Not JSON: nothing is held.
  }
  return {};
}
