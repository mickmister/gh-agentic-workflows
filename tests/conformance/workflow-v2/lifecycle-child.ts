import { spawn } from 'node:child_process';
import { readFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

const [root, mode] = process.argv.slice(2);
const record = (kind: string, pid: number) => appendFileSync(join(root, 'pids.jsonl'), JSON.stringify({ kind, pid, start: readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')[19] }) + '\n');

record('native-fixture', process.pid);
process.stdout.write('partial native output without settlement\n');

if (mode === 'escape') {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { detached: true, stdio: 'inherit' });

  record('escaped', child.pid!);
} else {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'inherit' });

  record('owned', child.pid!);
}

setInterval(() => {}, 1000);
