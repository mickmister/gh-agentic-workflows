import { afterAll } from 'vitest';
import { runPersistenceConformance } from '@tanstack/ai-persistence/testkit';
import { postgresNativePersistence } from '../../src/grouped-goal/native-persistence/index.ts';

const instances: ReturnType<typeof postgresNativePersistence>[] = [];

function make() {
  const p = postgresNativePersistence({ schema: 'native_conformance', pool: { connectionString: process.env.NATIVE_PG_URL! },
    // Dedicated test namespace owns the testkit's generated opaque keys/tenants.
    authorizeLogId: () => true, tenants: () => true });

  instances.push(p);

  return p;
}

runPersistenceConformance('PostgreSQL native stores', async () => { const p = make();

  await p.migrate();

  return p; }, {
  skip: ['messages','runs','interrupts','metadata','activities','generationRuns','artifacts','blobs'],
  twin: () => make(),
});
afterAll(async () => { await Promise.all(instances.map(p => p.close())); });
