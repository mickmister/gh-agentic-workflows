import { executeCommand } from './cli-command.js';

async function main() {
  if (process.argv.length !== 2) {
    process.stderr.write('ALOHAK_COMMAND_INVALID\n');

    return 1;
  }

  const chunks: Buffer[] = [];
  let bytes = 0;

  for await (const chunk of process.stdin) {
    const buffer = Buffer.from(chunk);

    bytes += buffer.length;

    if (bytes > 65_536) {
      process.stderr.write('ALOHAK_COMMAND_INVALID\n');

      return 1;
    }

    chunks.push(buffer);
  }

  return executeCommand(Buffer.concat(chunks).toString('utf8'), process.env, {
    stdout: text => { process.stdout.write(text); }, stderr: text => { process.stderr.write(text); },
  });
}

try { process.exitCode = await main(); }
catch { process.stderr.write('ALOHAK_OPERATION_FAILED\n'); process.exitCode = 1; }
