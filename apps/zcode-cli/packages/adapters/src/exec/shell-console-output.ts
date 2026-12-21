import type { ResolvedSpawnCommand } from "./execution-command.js";
import { resolveWindowsComSpec } from "./windows-executable.js";

// Local patch (shell-own-console): a shell that gets the output file as a descriptor keeps the
// console of its host - libuv leaves CREATE_NO_WINDOW out whenever a descriptor is inherited -
// and on Windows whatever the command starts may write straight into the console of the
// terminal: a browser opened by a script drew its log over the screen of the TUI. The command
// opens the file itself instead, the shell is started without descriptors and gets a console
// of its own. Git Bash opens the file first thing; cmd has no way to redirect itself, so the
// command runs in a second cmd.exe whose output the first one sends to the file.
export interface ShellConsoleOutputOptions {
  command: ResolvedSpawnCommand;
  env: NodeJS.ProcessEnv;
  outputFile: string;
}

/** The same command with its output sent to the file by the shell; undefined for a command
 * that is not one of the two forms the Bash tool starts on Windows. */
export function commandWritingOutputFile(
  options: ShellConsoleOutputOptions,
): ResolvedSpawnCommand | undefined {
  const { command, env, outputFile } = options;
  if (command.cwdDialect !== "cmd") {
    if (command.shell !== false || command.args[0] !== "-c") return undefined;
    const text = command.args.at(-1) ?? "";
    const redirect = `exec 1>>${bashQuote(outputFile.replaceAll("\\", "/"))} 2>&1`;
    return { ...command, args: [...command.args.slice(0, -1), `${redirect}\n${text}`] };
  }
  if (command.shell === false || command.args.length > 0) return undefined;
  const cmd = typeof command.shell === "string" ? command.shell : resolveWindowsComSpec(env);
  return {
    ...command,
    file: `"${cmd}" /d /s /c "${command.file}" 1>>${cmdQuote(outputFile)} 2>&1`,
  };
}

function bashQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function cmdQuote(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}
