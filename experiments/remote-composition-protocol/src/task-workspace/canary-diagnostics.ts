/** Closed vocabulary only: never accept runtime strings, payloads or errors. */
export type CanaryStage = 'guard' | 'temporary-state' | 'version' | 'listener' | 'sdk-start'
  | 'request-class' | 'request-body' | 'protocol' | 'permission-dispatch' | 'tool-response'
  | 'native-result' | 'filesystem-match' | 'cleanup' | 'complete' | 'worker-boundary';

export class CanaryDiagnostics {
  private current: CanaryStage = 'guard';
  private first?: CanaryStage;
  private nonAuxiliaryFailure = false;
  private terminalValid = false;
  private flags = {
    rejectedHeadRoot: false, rejectedOptionsRoot: false,
    syntheticExposureConfirmed: false, syntheticExposureUnknown: true,
    methodPost: false, methodGet: false, methodOther: false,
    endpointMessages: false, endpointCountTokens: false, endpointEventLogging: false,
    endpointOAuthUsage: false, endpointUnknown: false,
    versionMatched: false, listenerReady: false, requestSeen: false, requestClassAccepted: false,
    streamingRequested: false, jsonRequested: false, permissionDispatched: false,
    permissionAdmitted: false, toolResponseAccepted: false, nativeInitSeen: false,
    nativeResultSeen: false, nativeResultSuccess: false, filesystemMatched: false,
  };

  private terminalSeen = false;

  get failed() { return this.first !== undefined; }
  get exposureEligible() { return !this.nonAuxiliaryFailure && this.terminalValid; }
  exposure(present: boolean) {
    if (present && this.exposureEligible && this.flags.filesystemMatched
      && this.flags.permissionAdmitted && this.flags.toolResponseAccepted) {
      this.flags.syntheticExposureConfirmed = true;
      this.flags.syntheticExposureUnknown = false;
    }
  }
  permission(admitted: boolean) {
    this.mark('permissionDispatched');

    if (admitted) this.mark('permissionAdmitted');
    else this.fail('permission-dispatch');

    return admitted;
  }
  terminal(success: boolean) {
    this.mark('nativeResultSeen');

    if (this.terminalSeen || !success) this.fail('native-result');
    else this.mark('nativeResultSuccess');

    this.terminalValid = !this.terminalSeen && success;
    this.terminalSeen = true;
  }
  outcome(syntheticOAuthPresent: boolean) {
    if (!this.terminalSeen) this.fail('native-result');

    if (this.failed) return { probeFailed: true, realCredentialQualified: false, diagnostics: this.receipt() };

    this.stage('complete');

    return { nativeBashRan: true, syntheticOAuthPresent, realCredentialQualified: false, diagnostics: this.receipt() };
  }
  stage(stage: CanaryStage) { this.current = stage; }
  fail(stage: CanaryStage = this.current) {
    this.first ??= stage;

    if (stage !== 'request-class') {
      this.nonAuxiliaryFailure = true;
      this.flags.syntheticExposureConfirmed = false;
      this.flags.syntheticExposureUnknown = true;
    }
  }
  mark(flag: keyof CanaryDiagnostics['flags']) { this.flags[flag] = true; }
  receipt() {
    return { stage: this.first ?? this.current, ...this.flags };
  }
}
