#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const help = `alohak — local native workflow runner (pre-alpha)

Usage: alohak [command]

  (no command)                       Interactive terminal (requires a TTY)
  run <workflow> [input-json]         Run local-budget or local-release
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

// A dedicated executable entrypoint runs even through npm's bin symlink.
// Help/version never import the runtime or create local storage.
const args = process.argv.slice(2);

try {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) console.log(help);
  else if (args.length === 1 && ['--version', '-v'].includes(args[0])) {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

    console.log(version);
  } else if (args[0] === 'run' && args[1] === 'develop') {
    const { developCommand } = await import('./develop/cli.js');

    developCommand(args.slice(2));
  } else {
    const { main } = await import('./index.js');

    await main(args);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
