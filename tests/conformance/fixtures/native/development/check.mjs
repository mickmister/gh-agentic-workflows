import assert from 'node:assert/strict';
import {value} from './value.mjs';
assert.equal(value, 42, 'workflow-owned development acceptance');
assert.equal(process.env.INFERENCE_API_KEY, undefined);
