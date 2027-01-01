import { NativeDatabase, type NativeNamespace } from './database.ts';
import { PostgresLogStore } from './log.ts';
import { PostgresSessionIndexStore } from './sessions.ts';

export { NativeDatabase, identifier, type NativeNamespace } from './database.ts';
export { PostgresLogStore } from './log.ts';
export { PostgresSessionIndexStore } from './sessions.ts';

/** Pools and subscriptions belong to this instance. No implicit setup or global state. */
export function postgresNativePersistence(options: NativeNamespace) {
  const database = new NativeDatabase(options);

  return { stores: { log: new PostgresLogStore(database), sessions: new PostgresSessionIndexStore(database) },
    database, migrate: () => database.migrate(), close: () => database.close() };
}
