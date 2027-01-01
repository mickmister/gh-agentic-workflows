// Keep nested Node fetch/socket errors useful without dumping request bodies or env.
export function errorDiagnostic(error: unknown): unknown {
  if (!(error instanceof Error)) return String(error);

  const detail = error as Error & { code?: string; address?: string; port?: number; errors?: unknown[] };

  return { name: detail.name, message: detail.message, ...(detail.code ? { code: detail.code } : {}),
    ...(detail.address ? { address: detail.address } : {}), ...(detail.port ? { port: detail.port } : {}),
    ...(detail.cause ? { cause: errorDiagnostic(detail.cause) } : {}),
    ...(detail.errors ? { errors: detail.errors.map(errorDiagnostic) } : {}) };
}

export function storeStage(stage: string, detail?: unknown) {
  process.stderr.write(JSON.stringify({ kind: 'store-startup', stage, pid: process.pid, at: Date.now(), ...(detail ? { detail } : {}) }) + '\n');
}
