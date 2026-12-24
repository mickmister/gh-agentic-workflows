import * as engine from '../../vendor/backlog/dist/engine/index.js';
import { digest, validateGraph, type Graph, type Source, type Start, type TaskRef } from './contracts.js';
import type { TrackerReader } from './workflows.js';

/** Cold Backlog reader. Dependency reads never grant execution authority. */
export class BacklogTracker implements TrackerReader {
  constructor(readonly config: Parameters<typeof engine.ensureSetup>[0], readonly source: Source) {}
  async read(refs: TaskRef[]): Promise<Graph> {
    await engine.ensureSetup(this.config);
    const exported = await engine.exportTasks(this.config, '');
    const wanted = new Set(refs.map(r => r.id));
    const selected = exported.filter(t => wanted.has(t.uuid));
    const tasks = selected.map(t => ({ ref: { id: t.uuid, revision: digest(t) }, outcome: t.description,
      requires: (t.depends ?? []).map((id: string) => {
        const dependency = exported.find(d => d.uuid === id);

        if (!dependency) throw Error('dangling Backlog dependency');

        return { id, revision: digest(dependency) };
      }) }));
    const graph = { revision: digest({ tasks, source: this.source }), source: this.source, tasks };

    return validateGraph({ key: 'read', workspace: 'read', outcome: 'read', contextRefs: [], taskRefs: refs }, graph);
  }
}
