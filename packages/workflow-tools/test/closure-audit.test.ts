import { test } from 'node:test';
import assert from 'node:assert/strict';
import { disableServicePackages } from '../src/mcp.ts';
import { auditDynamicImports } from '../closure-audit.ts';

test('precise dynamic closure rejects unknown site and changed reviewed upstream bytes', () => {
  const services = { install(_input: unknown) { throw Error('Unreachable original installer'); } };

  disableServicePackages(services);
  assert.throws(() => services.install({ package: 'attacker-package', required: true }), /Dynamic service packages disabled/);
  assert.throws(() => Object.defineProperty(services, 'install', { value() {} }), TypeError);
  for (const source of [
    'require(name)', 'const load = require; load(name)',
    'import {createRequire as factory} from "node:module"; factory(import.meta.url)(name)',
    'import * as mod from "node:module"; const f=mod[key]; f(base)(name)',
    'export {createRequire as load} from "node:module"',
    'const load=module["require"]; load.resolve(name)',
    'process.getBuiltinModule("module").createRequire(base)(name)',
  ]) assert.throws(() => auditDynamicImports('unknown.mjs', source), /Unsupported/);
  assert.equal(auditDynamicImports('fixed.mjs', 'import("node:fs")'), 0);
  assert.throws(() => auditDynamicImports('unknown.mjs', 'import(packageName)'), /Unreviewed/);
  assert.throws(() => auditDynamicImports('/services-install-DCuDzMJ-.mjs', 'import(packageName)'), /Unreviewed/);
});
