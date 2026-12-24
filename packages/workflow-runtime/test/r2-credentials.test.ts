import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createHash } from 'node:crypto';
import { scopedStorage, deriveStorageCredentials, credentialProvider } from '../src/r2-credentials.ts';

const accountId = 'a'.repeat(32);
const config = { endpoint: `https://${accountId}.r2.cloudflarestorage.com`, accountId,
  bucket: 'existing-bucket', authorityPrefix: 'workflow/authority/', evidencePrefix: 'workflow/evidence/',
  accessKey: 'PARENT_ACCESS', secretKey: 'PARENT_SECRET', ttlSeconds: 600 };

test('locally derived R2 JWT scopes are disjoint, signed and expiring; shared access ID is legitimate', async () => {
  const now = 1700000000000, env = { PARENT_ACCESS: 'fixture-key', PARENT_SECRET: 'fixture-secret' };
  const credentials = deriveStorageCredentials(config, env, now);

  assert.equal(credentials.authority.accessKeyId, credentials.evidence.accessKeyId);
  assert.notEqual(credentials.authority.sessionToken, credentials.evidence.sessionToken);

  for (const [kind, value] of Object.entries(credentials)) {
    const token = Buffer.from(value.sessionToken, 'base64').toString();

    assert.ok(token.startsWith('jwt/'));
    const jwt = token.slice(4), parts = jwt.split('.');

    assert.equal(parts[2], createHmac('sha256', env.PARENT_SECRET).update(parts.slice(0, 2).join('.')).digest('base64url'));
    assert.equal(value.secretAccessKey, createHash('sha256').update(jwt).digest('hex'));
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());

    assert.deepEqual(claims.paths, { prefixPaths: [kind === 'authority' ? config.authorityPrefix : config.evidencePrefix], objectPaths: [] });
    assert.deepEqual(claims.actions, ['GetObject', 'PutObject']); assert.equal(claims.scope, undefined);
    assert.equal(claims.exp, now / 1000 + 600); assert.equal(claims.sub, accountId);
    assert.equal(claims.iss, env.PARENT_ACCESS); assert.equal(claims.aud, new URL(config.endpoint).host);
    await credentialProvider(value, () => now)();
    await assert.rejects(credentialProvider(value, () => now + 600000), /expired/);
  }
});
test('ambiguous endpoints, traversal, overlapping prefixes and absent host credentials fail closed', () => {
  for (const patch of [{ evidencePrefix: 'workflow/authority/sub/' }, { authorityPrefix: '../authority/' },
    { authorityPrefix: '/authority/' }, { authorityPrefix: 'authority' }, { endpoint: 'https://evil.invalid' }])
    assert.equal(scopedStorage.safeParse({ ...config, ...patch }).success, false);
  assert.throws(() => deriveStorageCredentials(config, {}), /parent credentials/);
});
