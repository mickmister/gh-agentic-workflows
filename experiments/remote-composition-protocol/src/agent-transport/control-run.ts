import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { ControlInput, ControlProbe, type ControlStage } from './control-probe.js';

/** Shared live/synthetic lifecycle. Failures stay fixed labels; never inspect error text. */
export async function runControl(stream: AsyncIterable<unknown> & { interrupt(): Promise<void>; close(): void },
  probe: ControlProbe, input: ControlInput, emit: (stage: ControlStage) => void) {
  let qualified = false;
  let interruptFailed = false;
  const interrupt = probe.active.then(async () => {
    try {
      probe.interruptSent();
      await stream.interrupt();
      probe.interruptAck();
    } catch {
      interruptFailed = true;
      emit('control-interrupt-failed');
      input.end();
      close();
    }
  });

  const close = () => {
    emit('control-close-start');

    try {
      stream.close();
      emit('control-close-completed');
    } catch {
      emit('control-close-failed');

      throw Error('Control close failed');
    }
  };

  // A close failure in the interrupt callback must not escape as an unhandled rejection.
  void interrupt.catch(() => {});

  try {
    const iterator = stream[Symbol.asyncIterator]();

    while (true) {
      let next: IteratorResult<unknown>;

      try {
        next = await iterator.next();
      } catch {
        emit('control-stream-failed');

        throw Error('Control stream failed');
      }

      if (next.done) { emit('control-stream-ended'); break; }

      const outcome = probe.observe(next.value);

      if (outcome === 'terminal') {
        let message: SDKUserMessage;

        message = probe.continue();

        try {
          input.send(message);
          probe.continuationInputSent();
        } catch {
          emit('control-input-failed');

          throw Error('Control input failed');
        }
      }

      if (outcome === 'qualified') { qualified = true; input.end(); }
    }

    if (!qualified || interruptFailed) throw Error('Control unqualified');

    await interrupt;
  } finally {
    input.end();
    close();
  }
}
