#!/usr/bin/env -S node --experimental-strip-types
// Deterministic executable override: these bytes are NOT native Pi events.
import { appendFileSync } from 'node:fs';

appendFileSync(process.env.PROOF_CAPTURE_ARGS!, JSON.stringify(process.argv.slice(2)) + '\n', { mode: 0o600 });
console.log(JSON.stringify({ text: 'ordinary prose', nested: { value: 42 } }));
