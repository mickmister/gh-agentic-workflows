#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { DevelopHost } from './develop/cli.js';

const help = `alohak — local native workflow runner (pre-alpha)

Usage: alohak [command]

  (no command)                       Interactive terminal (requires a TTY)
  run <workflow> [input-json]         Run local-budget or local-release
  run <file.ts> [input-json]          Execute one explicitly trusted native TS module
  --workflow <file.ts> <command>      Select its isolated status/watch/inbox/answer/recover
  run develop --workspace <path> --task <text>  Requires a trusted host (not yet wired)
  status [runId]                     Read native run state
  inbox                              List pending review tickets
  answer <ticket-json> <answers-json> Submit an exact inbox ticket
  recover                            Explicitly recover interrupted work
  watch [runId] [--once]              Read source-aware progress snapshots
  --help, -h                         Show this help
  --version, -v                      Show package version

ALOHAK_HOME must be an absolute private directory (0700).
Default: ~/.alohak/local-runner. No models or external services are used.
`;

// Import-safe trusted application entry point. No executable/module path injection.
export async function runCli(args: string[], startup: { developHost?: DevelopHost } = {}): Promise<number> {
  try {
    if (args.length === 1 && ['--help', '-h'].includes(args[0])) console.log(help);
    else if (args.length === 1 && ['--version', '-v'].includes(args[0])) {
      const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

      console.log(version);
    } else if (args[0] === 'run' && args[1] === 'develop') {
      const { developCommand } = await import('./develop/cli.js');
      const outcome = await developCommand(args.slice(2), startup.developHost);

      console.log(JSON.stringify(outcome));

      return outcome.status === 'integrated' ? 0 : 1;
    } else {
      const { main } = await import('./index.js');

      await main(args);
    }

    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));

    return 1;
  }
}

// Resolve npm's bin symlink, but stdin/eval importers may have '-' or a
// positional argument rather than a resolvable script in argv[1].
function isExecutableEntry(): boolean {
  try {
    return Boolean(process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url);
  } catch {
    return false;
  }
}

if (isExecutableEntry()) {
  process.exitCode = await runCli(process.argv.slice(2));
}
