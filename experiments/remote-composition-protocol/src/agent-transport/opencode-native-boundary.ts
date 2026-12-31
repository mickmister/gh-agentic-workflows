/** Narrow transaction observer for a future adapter seam, not an orchestrator.
 * Caller supplies the already identified active session and existing SDK client.
 * No prompt, server, tool, retry, status polling or continuation ownership. */
export type NativeBoundaryLabel = 'native-abort-request' | 'native-abort-true' | 'native-abort-false'
  | 'native-abort-http-error' | 'native-abort-uncertain' | 'native-idle-before-response'
  | 'native-idle' | 'native-session-conflict' | 'native-events-lost' | 'native-observer-closed';
export type NativeAbortClient = { session: { abort(options: {
  path: { id: string }; throwOnError: false; redirect: 'error';
}): Promise<{ data?: unknown; error?: unknown; response: Response }> } };

export function nativeAbortBoundary(client: NativeAbortClient, sessionId: string, emit: (label: NativeBoundaryLabel) => void) {
  if (!sessionId.trim()) throw Error('Identified active session required');

  let sent = false;
  let responseAccepted = false;
  let invalid = false;
  let idle = false;
  let closed = false;

  const fail = (label: NativeBoundaryLabel) => {
    invalid = true;
    emit(label);
  };

  return {
    async abort() {
      if (sent || closed || invalid) throw Error('Single abort only');

      sent = true;
      emit('native-abort-request');

      try {
        // Prevent fetch from replaying this effect through a 307/308 redirect.
        const result = await client.session.abort({ path: { id: sessionId }, throwOnError: false, redirect: 'error' });

        if (closed || invalid) return;

        if (!result.response.ok || result.error !== undefined) {
          fail('native-abort-http-error');

          return;
        }

        if (result.data === false) {
          fail('native-abort-false');

          return;
        }

        if (result.data !== true) {
          fail('native-abort-uncertain');

          return;
        }

        responseAccepted = true;
        emit('native-abort-true');
      } catch {
        fail('native-abort-uncertain');
      }
    },
    event(event: unknown) {
      if (closed || invalid) return;

      if (!event || typeof event !== 'object' || Array.isArray(event)) {
        fail('native-events-lost');

        return;
      }

      const value = event as { type?: unknown; properties?: unknown };

      // Validate the common envelope before ignoring unrelated native variants.
      // Payload schemas remain variant-specific; no unknown payload is retained.
      if (typeof value.type !== 'string' || !value.type.trim() || value.type !== value.type.trim()
        || !value.properties || typeof value.properties !== 'object' || Array.isArray(value.properties)) {
        fail('native-events-lost');

        return;
      }

      if (value.type !== 'session.idle') return;

      if ((value.properties as { sessionID?: unknown }).sessionID !== sessionId) {
        fail('native-session-conflict');

        return;
      }

      if (!sent || !responseAccepted) {
        fail('native-idle-before-response');

        return;
      }

      idle = true;
      emit('native-idle');
    },
    lost() {
      if (!closed) fail('native-events-lost');
    },
    close() {
      if (!closed) {
        closed = true;
        emit('native-observer-closed');
      }
    },
    // Only an abort/idle observation, NOT terminal/quiescence/continuation qualification.
    observed() { return !closed && !invalid && responseAccepted && idle; },
  };
}
