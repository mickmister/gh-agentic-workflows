export function stableJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);

  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';

  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) throw Error('Expected JSON');

  const object = value as Record<string, unknown>;

  return '{' + Object.keys(object).sort().map(key => JSON.stringify(key) + ':' + stableJson(object[key])).join(',') + '}';
}

export async function remoteDigest(value: unknown) {
  const bytes = new TextEncoder().encode(stableJson(value));

  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
}
