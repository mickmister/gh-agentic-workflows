import { readFileSync } from 'node:fs';
import { assertEvidence } from './evidence.ts';

try {
  const { audit, proof } = JSON.parse(readFileSync(0, 'utf8'));
  if (!audit.endsWith('\n')) throw new Error('Incomplete archived audit');
  assertEvidence(audit, proof);
  console.log('Archived CargoWall pre/main/post network evidence verified.');
} catch {
  console.error('Archived CargoWall lifecycle evidence missing or invalid; private payload withheld.');
  process.exitCode = 1;
}
