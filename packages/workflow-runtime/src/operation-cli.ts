import { dispatch, type Host, type Result } from './workflow-operation.ts';

export async function cli(input: string, host: Host): Promise<Result> {
  let value: unknown;

  try { value = JSON.parse(input); } catch { value = null; }

  return dispatch(value,host);
}
