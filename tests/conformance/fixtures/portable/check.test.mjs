import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
test('graph input and credential separation', () => {
  assert.equal(JSON.parse(readFileSync('inputs.json','utf8')).message, 'portable');
  for (const key of ['GITHUB_TOKEN','AWS_SECRET_ACCESS_KEY','INFERENCE_API_KEY','QRSPI_TOOL_TOKEN']) assert.equal(process.env[key], undefined);
});
