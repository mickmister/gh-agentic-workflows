import { appendFileSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bounded } from './bounded.ts';

const root = process.env.PROOF_LIFE_ROOT!;

appendFileSync(join(root, 'pids.jsonl'), JSON.stringify({ kind: 'adapter', pid: process.pid, start: readFileSync(`/proc/${process.pid}/stat`, 'utf8').split(') ')[1].split(' ')[19] }) + '\n');
mkdirSync(join(root, 'pi'), { recursive: true });
writeFileSync(join(root, 'pi/models.json'), JSON.stringify({ providers: { hosted: { models: [{ id: 'fixture' }] } } }));
const result = await bounded(process.execPath, ['--experimental-strip-types', '--import', resolve(import.meta.dirname, 'lifecycle-hook.ts'), resolve(import.meta.dirname, '../../../packages/workflow-runtime/src/pi-launch.ts'), '-p', 'offline fixture'], {
  ms: process.env.PROOF_LIFE_MODE === 'normal' ? 250 : 20000, bytes: 100000, inheritedGroup: true,
  env: { ...process.env, PI_CODING_AGENT_DIR: join(root, 'pi'), WORKFLOW_MODEL: 'fixture', INFERENCE_BASE_URL: 'http://127.0.0.1:1', INFERENCE_API_KEY: 'offline-fixture' },
});

console.log(JSON.stringify(result));
