import {
  check,
  historySnapshot,
  observeCommand,
  observeSigning,
  runWalletScenario,
  stateSnapshot,
  type WalletFactory,
} from './wallet-scenario.js';

export function runSignatureRejectionUx(createWallet?: WalletFactory) {
  const message = [5, 9];
  const signature = Array<number>(64).fill(7);
  const disconnected = ['disconnected', null] as const;
  const alice = ['connected', 'alice'] as const;

  return runWalletScenario(
    'signature-rejection-ux',
    {
      accounts: [{ id: 'alice' }],
      signingOutcomes: [
        { kind: 'reject' },
        { kind: 'approve', signature: new Uint8Array(signature) },
      ],
    },
    async (context) => {
      const { wallet, changes, notificationSequences } = context;
      check(
        context,
        'connect',
        'ok',
        observeCommand(() => wallet.connect('alice')),
      );
      const afterConnect = [...notificationSequences];
      check(
        context,
        'first-signing-result',
        ['rejected', null],
        await observeSigning(wallet, new Uint8Array(message)),
      );
      check(
        context,
        'history-before-retry',
        [
          [1, 'connect', 'alice', disconnected, alice, null, 'ok'],
          [2, 'signMessage', null, alice, alice, message, 'rejected'],
        ],
        historySnapshot(wallet),
      );
      check(
        context,
        'state-after-rejection',
        alice,
        stateSnapshot(wallet.state),
      );
      check(
        context,
        'changes-before-retry',
        [alice],
        changes.map(stateSnapshot),
      );

      check(
        context,
        'retry-result',
        ['ok', signature],
        await observeSigning(wallet, new Uint8Array(message)),
      );
      check(
        context,
        'retry-history',
        [[3, 'signMessage', null, alice, alice, message, 'ok']],
        historySnapshot(wallet).slice(2),
      );
      check(context, 'state-after-retry', alice, stateSnapshot(wallet.state));
      check(
        context,
        'changes-after-retry',
        [alice],
        changes.map(stateSnapshot),
      );
      check(context, 'notification-checkpoints', [[1]], [afterConnect]);
    },
    createWallet,
  );
}
