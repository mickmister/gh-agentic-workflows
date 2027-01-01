import type { SessionIdentity } from "./session.ts";
import type { Scope } from "./evidence.ts";

export interface EvidenceSink {
  event(kind: "stage" | "started" | "completed" | "failed" | "heartbeat" | "acp" | "native" | "pi" | "command" | "progress", scope?: Scope, data?: unknown): void;
  scope(session?: SessionIdentity): Scope;
  begin(operation: string, scope?: Scope, id?: string): Promise<(error?: unknown) => Promise<void>>;
  flush(): Promise<void>;
  failureReason(): unknown;
}
