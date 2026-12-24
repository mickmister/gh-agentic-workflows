import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const text=readFileSync('/opt/benchmarks/environment/fixtures/web/example.ts','utf8');

assert.match(text,/answer = 6 \* 7/);
console.log(JSON.stringify({sourceInspection:'passed',modelSessionObserved:false}));
