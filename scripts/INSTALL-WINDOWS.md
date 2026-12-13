# ZCode CLI for Windows: install, update, uninstall

The scripts in this folder build the terminal CLI of this fork on the machine that runs it and keep
it up to date. Nothing has to be downloaded by hand.

## Requirements

- Windows 10 or 11 with Windows PowerShell 5.1, which is part of the system
- Git for Windows: `winget install --id Git.Git -e`, then open a new terminal window
- About 8 GB of free disk space: the source checkout (6 GB) and the installed CLI (220 MB per version)

## Install

One line in PowerShell:

```powershell
irm https://raw.githubusercontent.com/lemur-galago/ZCode/main/scripts/install.ps1 | iex
```

Or from a saved copy of [install.ps1](install.ps1):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1
```

What happens:

1. The fork is cloned to `%LOCALAPPDATA%\ZCodeCLI-src` (the first time only). When the folder
   holds a checkout already, it is brought to `origin/main` first, so the line installs and
   updates alike (`-NoSync` builds the checkout as it is).
2. Node.js 24 is downloaded from nodejs.org and checked against its SHA-256 checksum, the
   dependencies are installed and the CLI is built. The first install takes about 20 minutes.
3. The build is installed side by side into
   `%LOCALAPPDATA%\Programs\ZCodeCLI\versions\<date>-<commit>`, and the launcher `bin\zcode.cmd`
   is pointed at it. The installed CLI is started once to prove that it works.
4. `%LOCALAPPDATA%\Programs\ZCodeCLI\bin` is added to the user PATH.

Open a **new** terminal window and run `zcode`. Windows that were already open keep the old PATH.
In Git Bash the command is `zcode` as well: a small shell wrapper is installed next to `zcode.cmd`.

### Options

| Option | Meaning |
| --- | --- |
| `-InstallDir <dir>` | Install root. Default `%LOCALAPPDATA%\Programs\ZCodeCLI` |
| `-SourceDir <dir>` | Where the source checkout lives. Default `%LOCALAPPDATA%\ZCodeCLI-src` |
| `-NodeVersion <x.y.z>` | Node.js used for the build and shipped as the runtime. Default `24.14.0` |
| `-KeepVersions <n>` | Installed versions to keep. Older ones are deleted after an install. Default `3`, `0` keeps all |
| `-NoPathUpdate` | Leave the user PATH alone |
| `-SkipBuild` | The tree is already built and assembled (`.build\portable-info.json` exists): only install |
| `-NoSync` | Started outside a checkout: build the existing checkout in `-SourceDir` as it is, do not bring it to `origin/main` first |
| `-Uninstall` | Remove the install folder and the PATH entry. The source checkout stays |

A version that an open zcode window was started from is never deleted or replaced: it goes at the
next install after that window is closed.

After an install the installer also removes what it no longer needs itself: the downloaded Node.js
archive once it is extracted (one left by an older installer goes at the next install), and the
packages that no project uses any more from the store of pnpm, the package manager of the build,
which never removes them on its own.

## Update

```powershell
zcode update
```

checks at once: without the once-a-day limit and without a question it brings the source checkout
to `origin/main`, builds and installs (several minutes), and exits without starting the CLI. When
the server has nothing new it says so and does nothing. It also finishes an update whose install
failed: the checkout has the commits already, the installed version is still the former one.

`zcode` (an ordinary start) checks the fork once a day, before it starts. When there are new commits it lists them and
asks `Установить сейчас? [y/N]` ("install now?"):

- `y` pulls the sources, builds and installs the new version (several minutes), then starts it.
- `n` or Enter starts the current version; the question comes back the next day.

Commands that only print and exit (`--version`, `--help`, `-p`, `app-server`, `doctor`) never wait
for the check. Without a terminal on stdin (scripts, `zcode -p`) nothing is asked: one line goes to
stderr instead and names `zcode update`; the next start from a terminal asks.

When the history on the server was rewritten (the fork puts its commits under every new upstream
release again and pushes with force, so every other checkout keeps the former history), the
checkout has commits the server lacks. The update then puts the checkout on the history of the
server as a whole; its former state stays in the branch `backup-before-update`. A checkout with
uncommitted changes to tracked files is never moved: the update says so and does nothing until
they are committed or undone. Untracked files are left as they are. A checkout that is only
ahead of the server (commits of its own that were not pushed, as in the one the development
happens in) is not moved either: there is nothing to install, and `zcode update` says so.

A machine that still has a launcher without `zcode update` gets the update with the installer line
of the install section: started outside a checkout, the installer brings the checkout in
`-SourceDir` to `origin/main` by the same rules and then builds it.

Offline, the check gives up after 10 seconds and is not tried again for an hour. When there is an
update, its commits are downloaded before the question; a big one (an upstream merge) takes a
minute or more, and the start prints `Скачиваю обновление исходников...` ("downloading the update")
while it waits. An update that cannot be downloaded in 10 minutes is tried again the next day.

To build the checkout as it is, without bringing it to the server first:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "%LOCALAPPDATA%\ZCodeCLI-src\scripts\install.ps1"
```

## When the CLI is killed or crashes

A TUI that ends by itself puts the terminal back: mouse off, the ordinary screen, the cursor
shown. A process that is killed or crashes cannot, and until now the tab kept its last frame with
every mouse move typed into the command line. The launcher now puts the terminal back in that case
and names the exit code:

```
zcode ended with code 1. The terminal is put back to normal. The session is saved: reopen it with zcode --resume
```

`zcode --resume` lists the saved sessions; the one that was cut short is complete up to its last
saved step. Nothing is printed when the output is not a terminal (`zcode -p` in a script) or for a
command that never opens the TUI (`-p`, `--version`, `app-server`). In Git Bash the shell wrapper
does it, so it holds when the launcher itself was killed as well: it runs the same script of the
newest installed version, because Git Bash swallows one of the sequences that its own commands
print (the one that switches `modifyOtherKeys` off). Only when no installed version has the
script the wrapper prints what it can itself. It does not help when the whole chain is ended at
once (the terminal tab is closed): there is nobody left to write anything.

## Uninstall

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "%LOCALAPPDATA%\ZCodeCLI-src\scripts\install.ps1" -Uninstall
```

Delete `%LOCALAPPDATA%\ZCodeCLI-src` by hand when you no longer need the sources.

## Files

| File | Role |
| --- | --- |
| [install.ps1](install.ps1) | Installs and updates: toolchain, build, side-by-side install, PATH |
| [zcode-launcher.cmd](zcode-launcher.cmd) | Installed as `bin\zcode.cmd`. Finds the newest version, runs the update check (`zcode update`: at once, then exit), starts the CLI |
| [zcode](zcode) | Shell wrapper for Git Bash, installed as `bin\zcode`. Starts the launcher and puts the terminal back when the CLI, or the launcher itself, was killed |
| [terminal-reset.mjs](terminal-reset.mjs) | Puts the terminal back after the CLI process is gone: run by the launcher of every installed version with the exit code of the CLI, and by the shell wrapper of the newest version. Test, also that the wrapper and the launcher agree with it: `node --test scripts/test/terminal-reset.test.mjs` |
| [check-update.mjs](check-update.mjs) | The daily update check and `zcode update`. Copied into every installed version. Test of the check, the launcher and the installer on a rewritten history: `node --test scripts/test/self-update.test.mjs` |
| [assemble-portable.mjs](assemble-portable.mjs) | Packs a built tree into the portable folder `ZCode-CLI-Portable` |
| [portable-production-react.mjs](portable-production-react.mjs) | Step of the assembler: the TUI of the package loads the production build of React whatever `NODE_ENV` says; the environment of the agent process is not changed. Test: `node --test scripts/test/portable-production-react.test.mjs` |

The CLI shares the `~\.zcode` storage with the ZCode desktop app.
