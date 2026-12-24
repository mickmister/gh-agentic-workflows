import { readFile, writeFile } from 'node:fs/promises';
import { binding } from './binding.js';

const [file, operation, goal, target, output] = process.argv.slice(2);
const b = await binding(JSON.parse(await readFile(file, 'utf8')));

try {
  let result: unknown;

  if (operation === 'recover') result = await b.worker.reconcile();
  else if (operation === 'sweep') result = await b.worker.recoverOnWorker({ now: Date.now() + 1000 });
  else if (operation === 'deliver') result = await b.human.deliver(target);
  else if (operation === 'respond') result = await b.human.respond(JSON.parse(target));
  else {
    const unit = (await b.store.inspect(goal, 'caller')).units.find(u => u.id === target)!.unit;

    result = await b.worker.drive(goal, unit);
  }

  await writeFile(output, JSON.stringify(result));
} finally { await b.close(); }
