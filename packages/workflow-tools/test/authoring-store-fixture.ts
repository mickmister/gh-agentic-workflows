// Atomic in-memory substitute for private S3; never live qualification.
import type { AuthoringStore, AuthoringDraft, AuthoringEffect } from '../src/remote-authoring.ts';

export function authoringStoreFixture() {
  const drafts = new Map<string, AuthoringDraft>(), effects = new Map<string, AuthoringEffect>();
  let loseEffect = false;
  const store: AuthoringStore = {
    async readDraft(id) { return structuredClone(drafts.get(id) ?? null); },
    async createDraft(id, value) { if (drafts.has(id)) return false;

      drafts.set(id, structuredClone(value));

      return true; },
    async readEffect(id) { return structuredClone(effects.get(id) ?? null); },
    async createEffect(id, value) { if (effects.has(id)) return false;

      effects.set(id, structuredClone(value));

      if (loseEffect) throw Error('lost effect ACK');

      return true; },
  };

  return { store, drafts, effects, loseEffect() { loseEffect = true; } };
}
