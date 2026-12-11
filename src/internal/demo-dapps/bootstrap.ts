import { registerWallet } from '@wallet-standard/wallet';
import {
  createSyntheticWallet,
  type FixtureOptions,
  type SyntheticWalletFixture,
} from '../wallet-standard/bridge.js';
import { mountMessageReceipt } from './message-receipt.js';
import { mountSessionNotebook } from './session-notebook.js';

export type DemoId = 'message-receipt' | 'session-notebook';
export type DiscoveryOrder = 'wallet-first' | 'app-first';

export interface DemoRun {
  readonly fixture: SyntheticWalletFixture;
  disposeApp(): void;
}

let started = false;

export async function startDemo(
  demo: DemoId,
  order: DiscoveryOrder,
  options: FixtureOptions,
): Promise<DemoRun> {
  if (started) throw new Error('Use a new document for each demo execution');
  started = true;
  const fixture = createSyntheticWallet(options);
  const mount =
    demo === 'message-receipt' ? mountMessageReceipt : mountSessionNotebook;
  let unmount: (() => void) | undefined;
  try {
    if (order === 'wallet-first') registerWallet(fixture.wallet);
    unmount = mount(document);
    if (order === 'app-first') registerWallet(fixture.wallet);
  } catch (error) {
    const failures: unknown[] = [error];
    try {
      unmount?.();
    } catch (failure) {
      failures.push(failure);
    }
    try {
      await fixture.dispose();
    } catch (failure) {
      failures.push(failure);
    }
    if (failures.length > 1) {
      const messages = failures.map((failure) =>
        failure instanceof Error ? failure.message : String(failure),
      );
      throw new AggregateError(failures, messages.join(' | '), {
        cause: error,
      });
    }
    throw error;
  }

  return {
    fixture,
    disposeApp() {
      const dispose = unmount;
      unmount = undefined;
      dispose?.();
    },
  };
}
