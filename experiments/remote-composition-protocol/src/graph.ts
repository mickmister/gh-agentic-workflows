import { z } from 'zod';

export const acceptedGraph=z.object({tasks:z.array(z.object({uuid:z.string().uuid(),name:z.string(),depends:z.array(z.string().uuid()),workflow:z.literal('feature@v1'),notes:z.string(),source:z.object({scope:z.string(),revision:z.string()})}))});
export type AcceptedGraph=z.infer<typeof acceptedGraph>;

export function readyTasks(graph:AcceptedGraph,qualified:ReadonlySet<string>){return graph.tasks.filter(t=>!qualified.has(t.uuid)&&t.depends.every(id=>qualified.has(id)));}
