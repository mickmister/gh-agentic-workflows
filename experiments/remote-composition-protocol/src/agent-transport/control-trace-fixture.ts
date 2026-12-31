import { ControlInput, ControlProbe, type ControlStage } from './control-probe.js';
import { runControl } from './control-run.js';

// Synthetic only: never imports query(), spawns an agent or reads environment.
const mode = process.argv[2];
const sentinel = 'SYNTHETIC_CONTROL_PRIVATE_SENTINEL';

const emit = (stage: ControlStage) => { process.send?.({ stage, raw: sentinel, session_id: sentinel }); };

const probe = new ControlProbe(sentinel, emit);
const input = new ControlInput();
const initialResult = { type: 'result', subtype: 'success', is_error: false, session_id: sentinel, uuid: 'first', result: '' };
let interrupted!: () => void;
const ack = new Promise<void>(resolve => { interrupted = resolve; });
let closed = false;
let signalClosed!: () => void;
const closing = new Promise<void>(resolve => { signalClosed = resolve; });
const stream = {
  async interrupt() {
    if (mode === 'interrupt-failed') throw Error(sentinel);

    interrupted();
  },
  close() { closed = true; signalClosed();

 if (mode === 'close-failed') throw Error(sentinel); },
  async *[Symbol.asyncIterator]() {
    yield { type: 'system', subtype: 'init', session_id: sentinel };

    if (mode === 'stream-failed-before-active') throw Error(sentinel);

    if (mode === 'late-result') {
      yield { type: 'assistant', session_id: sentinel, parent_tool_use_id: null, uuid: 'old-call',
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 'old', name: 'mcp__control__hold_active', input: {} }] } };
    }

    const holding = probe.hold('initial', {});

    await Promise.race([ack, closing]);

    if (closed) return;

    // Allow the controller to observe acknowledgement before explicit terminal.
    await Promise.race([holding, closing]);

    if (closed) return;

    yield initialResult;

    if (mode === 'stream-failed') throw Error(sentinel);

    if (mode === 'stream-ended' || mode === 'close-failed') return;

    if (mode === 'repeat-init') { yield { type: 'system', subtype: 'init', session_id: sentinel };

 return; }

    if (mode === 'session') { yield { type: 'system', subtype: 'status', session_id: 'replacement' };

 return; }

    if (mode === 'uuid') { yield { ...initialResult };

 return; }

    if (mode === 'shape') { yield { type: 'assistant', session_id: sentinel, parent_tool_use_id: null, message: { role: 'assistant', content: sentinel } };

 return; }

    // A late initial result still has a valid original-session call reference.
    if (mode === 'late-result') {
      yield { type: 'user', session_id: sentinel, parent_tool_use_id: null, uuid: 'late',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'old', content: sentinel }] } };

      return;
    }

    yield { type: 'assistant', session_id: sentinel, parent_tool_use_id: null, uuid: 'call',
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 'ack', name: 'mcp__control__acknowledge_control', input: { marker: sentinel } }] } };
    const response = probe.acknowledge('continuation', { marker: sentinel });

    yield { type: 'user', session_id: sentinel, parent_tool_use_id: null, uuid: 'receipt',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ack', content: mode === 'response' ? 'rejected' : response }] } };
    yield { ...initialResult, uuid: 'second', result: 'CONTROL_OK' };
  },
};

try {
  // Both dependency output streams must terminate inside the real supervisor.
  console.log(sentinel);
  console.error(sentinel);
  await runControl(stream, probe, input, emit);
} catch {
  process.send?.({ stage: 'prompt-failed', failure: 'unknown', error: sentinel });
  process.exitCode = 1;
} finally {
  if (!closed) process.exitCode = 1;

  process.disconnect?.();
}
