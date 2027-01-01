import { Evidence, sessionSpan } from "../../../packages/workflow-runtime/src/evidence.ts";
import { developmentThread, type DevelopmentBinding } from "./development-context.ts";

export { sessionSpan };
export { eventKinds } from '../../../packages/workflow-runtime/src/evidence.ts';
export const operations = ["session", "worker", "qrspi_context", "qrspi_document", "qrspi_dispatch", "workspace_operation", "workspace_workers", "development_control", "command"] as const;
export type Operation = typeof operations[number];
export class ExecutionEvidence extends Evidence<DevelopmentBinding, Operation> {
  constructor(binding: DevelopmentBinding, executionId: string, privateWrite: (suffix: string, value: unknown) => Promise<unknown>, budgets = { bytes: 256_000_000, events: 1000000, chunks: 16384 }) {
  const attribute = (key: string, value: string) => ({ key, value: { stringValue: value } });

  super(binding, executionId, privateWrite, budgets, {
   control: "development_control", service: "qrspi-hosted",
   chunk: () => ({ threadId: `threads/${developmentThread(binding)}`, engineSha: /^[a-f0-9]{40}$/.test(process.env.GITHUB_SHA ?? "") ? process.env.GITHUB_SHA : null }),
   resource: () => [attribute("service.name", "qrspi-hosted"), attribute("qrspi.execution_id", executionId), attribute("qrspi.workspace_ref", binding.workspace_ref), attribute("qrspi.process", binding.process), attribute("thread" in binding ? "qrspi.thread" : "qrspi.bead", developmentThread(binding))],
  });
  }
}
