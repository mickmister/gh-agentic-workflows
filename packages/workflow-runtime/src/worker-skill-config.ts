import { z } from 'zod';
import { path as resourcePath } from '../../workflow-tools/src/contracts.ts';

export const deploymentSkillsPath = 'agent-workflows/skills.json';
const selection = z.strictObject({ include: z.array(resourcePath).default([]), sets: z.array(z.string()).default([]), exclude: z.array(z.string()).default([]), override: z.record(z.string(), resourcePath).default({}) });

export const deploymentSkills = z.strictObject({ version: z.literal(1), repositoryDiscovery: z.boolean().default(true), global: selection.default({ include: [], sets: [], exclude: [], override: {} }), sets: z.record(z.string(), z.array(resourcePath)).default({}), roles: z.record(z.string(), selection).default({}) });
