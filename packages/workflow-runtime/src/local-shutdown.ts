/** Empty process memory never attests a durable namespace. Fail closed until
 * supported bounded read-only restart reconciliation establishes completeness. */
export function localShutdownExitCode(report: { restartReconciliation: string; unresolved: readonly string[]; undrained: readonly string[]; transport: { drained: boolean; disposed: boolean } }, network: { socketsClosed: boolean }): 0 | 1 {
  return report.restartReconciliation !== 'complete' || report.unresolved.length > 0 || report.undrained.length > 0
    || !report.transport.drained || !report.transport.disposed || !network.socketsClosed ? 1 : 0;
}
