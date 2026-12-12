import { SignatureRejectedError } from '../wallet/message-signer.js';
import {
  createWalletMock,
  MockWalletError,
  type MockWallet,
  type MockWalletCall,
  type MockWalletOptions,
  type MockWalletState,
} from '../wallet/mock-wallet.js';

export type CoreUxScenarioId =
  'signature-rejection-ux' | 'account-switch' | 'wallet-disconnection';

export const requiredCheckIds = {
  'signature-rejection-ux': [
    'connect',
    'first-signing-result',
    'history-before-retry',
    'state-after-rejection',
    'changes-before-retry',
    'retry-result',
    'retry-history',
    'state-after-retry',
    'changes-after-retry',
    'notification-checkpoints',
  ],
  'account-switch': [
    'connect',
    'initial-signing-result',
    'switch',
    'state-after-switch',
    'unknown-switch',
    'state-after-unknown-switch',
    'redundant-switch',
    'state-after-redundant-switch',
    'post-switch-signing-result',
    'changes',
    'history',
    'notification-checkpoints',
  ],
  'wallet-disconnection': [
    'connect',
    'initial-signing-result',
    'disconnect',
    'disconnected-state',
    'redundant-disconnect',
    'disconnected-signing-result',
    'disconnected-switch',
    'state-before-reconnect',
    'reconnect',
    'reconnected-state',
    'reconnected-signing-result',
    'changes',
    'history',
    'notification-checkpoints',
  ],
} satisfies Record<CoreUxScenarioId, readonly string[]>;

type ComparableObservation =
  null | boolean | number | string | readonly ComparableObservation[];

type Observation =
  | ComparableObservation
  | readonly Observation[]
  | { readonly [key: string]: Observation };

export interface ScenarioCheck {
  readonly id: string;
  readonly expected: Observation;
  readonly observed: Observation;
  readonly passed: boolean;
}

export interface ScenarioRunError {
  readonly phase: 'setup' | 'execute' | 'cleanup';
  readonly operation: string;
  readonly message: string;
}

export type ScenarioResult<Id extends CoreUxScenarioId = CoreUxScenarioId> = {
  readonly id: Id;
  readonly scope: 'wallet';
  readonly checks: readonly ScenarioCheck[];
} & (
  | { readonly status: 'passed' | 'assertion-failed' }
  | { readonly status: 'error'; readonly errors: readonly ScenarioRunError[] }
);

export interface WalletScenarioContext {
  readonly wallet: MockWallet;
  readonly changes: readonly MockWalletState[];
  readonly notificationSequences: readonly (number | null)[];
  record(check: ScenarioCheck): void;
}

export type WalletFactory = (options: MockWalletOptions) => MockWallet;

export async function runWalletScenario<Id extends CoreUxScenarioId>(
  id: Id,
  options: MockWalletOptions,
  execute: (context: WalletScenarioContext) => Promise<void>,
  createWallet: WalletFactory = createWalletMock,
): Promise<ScenarioResult<Id>> {
  const checks: ScenarioCheck[] = [];
  const errors: ScenarioRunError[] = [];
  const changes: MockWalletState[] = [];
  const notificationSequences: (number | null)[] = [];
  let wallet: MockWallet | undefined;
  let unsubscribe: (() => void) | undefined;
  let operation = 'createWallet';

  function report(phase: ScenarioRunError['phase'], error: unknown) {
    let message = 'Unknown exception';
    try {
      const detail = error instanceof Error ? error.message : error;
      if (typeof detail === 'string') message = detail;
    } catch {
      // A failure while reading diagnostics must not interrupt teardown.
    }
    errors.push({ phase, operation, message });
  }

  try {
    const activeWallet = createWallet(options);
    wallet = activeWallet;
    operation = 'subscribe';
    unsubscribe = activeWallet.onChange((state) => {
      changes.push(state);
      const entry = activeWallet.history.at(-1);
      notificationSequences.push(
        entry?.after === state && activeWallet.state === state
          ? entry.sequence
          : null,
      );
    });
    operation = 'runScenario';
    await execute({
      wallet,
      changes,
      notificationSequences,
      record: (check) => {
        checks.push(check);
      },
    });
  } catch (error) {
    report(operation === 'runScenario' ? 'execute' : 'setup', error);
  } finally {
    operation = 'unsubscribe';
    try {
      unsubscribe?.();
    } catch (error) {
      report('cleanup', error);
    }

    operation = 'reset';
    try {
      wallet?.reset();
    } catch (error) {
      report('cleanup', error);
    }
  }

  const result = { id, scope: 'wallet' as const, checks };
  if (errors.length > 0) return { ...result, status: 'error', errors };
  const required = requiredCheckIds[id];
  const passed =
    checks.length === required.length &&
    checks.every(
      (check, index) => check.passed && check.id === required[index],
    );
  return { ...result, status: passed ? 'passed' : 'assertion-failed' };
}

export function check(
  context: WalletScenarioContext,
  id: string,
  expected: ComparableObservation,
  observed: ComparableObservation,
): void {
  // Scenario checks use only finite scalar values and ordered tuples.
  const passed = JSON.stringify(expected) === JSON.stringify(observed);
  context.record({ id, expected, observed, passed });
}

function classify(error: unknown): MockWalletCall['result'] {
  if (error instanceof SignatureRejectedError) return 'rejected';
  if (error instanceof MockWalletError) return error.code;
  throw error;
}

export function observeCommand(command: () => void): MockWalletCall['result'] {
  try {
    command();
    return 'ok';
  } catch (error) {
    return classify(error);
  }
}

export async function observeSigning(wallet: MockWallet, message: Uint8Array) {
  const signing = wallet.signMessage(message);
  try {
    return ['ok', Array.from(await signing)] as const;
  } catch (error) {
    return [classify(error), null] as const;
  }
}

export function stateSnapshot(state: MockWalletState) {
  return [state.status, state.activeAccount?.id ?? null] as const;
}

export function historySnapshot(wallet: MockWallet) {
  return wallet.history.map(
    (call) =>
      [
        call.sequence,
        call.operation,
        call.requestedAccountId ?? null,
        stateSnapshot(call.before),
        stateSnapshot(call.after),
        call.message ?? null,
        call.result,
      ] as const,
  );
}
