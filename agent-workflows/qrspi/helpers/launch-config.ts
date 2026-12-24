import { fileURLToPath } from 'node:url';
import { writeLaunchConfig } from '../../../packages/workflow-runtime/src/launch-config.ts';

/** Only the trusted QRSPI host selects methodology tool registration. */
export function workspaceLaunchConfig(directory: string) {
  return writeLaunchConfig(directory, fileURLToPath(new URL('./workspace-extension.ts', import.meta.url)));
}
