import { createInterface } from 'node:readline';
import { mkdir } from 'node:fs/promises';
import { z } from 'zod';
import { FactorySubject, operationSchema } from './subject.js';

const evidence = process.env.FACTORY_EVIDENCE;

if (evidence) await mkdir(evidence, { recursive: true });

const subject = new FactorySubject(evidence);
const request = z.strictObject({ id: z.union([z.string(), z.number()]), operation: operationSchema, scenario: z.unknown().optional() });

try {
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    let id: string | number | null = null;

    try { const frame = request.parse(JSON.parse(line));

      id = frame.id;
      const snapshot = await subject.perform(frame.operation, frame.scenario);

      console.log(JSON.stringify({ id, ok: true, snapshot }));
    } catch (error) { console.log(JSON.stringify({ id, ok: false, error: String(error) })); }
  }
} finally { await subject.close(); }
