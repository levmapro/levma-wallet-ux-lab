import {
  check,
  historySnapshot,
  observeCommand,
  observeSigning,
  runWalletScenario,
  stateSnapshot,
  type WalletFactory,
} from './wallet-scenario.js';

export function runWalletDisconnection(createWallet?: WalletFactory) {
  const firstSignature = Array<number>(64).fill(11);
  const secondSignature = Array<number>(64).fill(22);
  const disconnected = ['disconnected', null] as const;
  const alice = ['connected', 'alice'] as const;
  const bob = ['connected', 'bob'] as const;

  return runWalletScenario(
    'wallet-disconnection',
    {
      accounts: [{ id: 'alice' }, { id: 'bob' }],
      signingOutcomes: [
        { kind: 'approve', signature: new Uint8Array(firstSignature) },
        { kind: 'approve', signature: new Uint8Array(secondSignature) },
      ],
    },
    async (context) => {
      const { wallet, changes, notificationSequences } = context;
      check(
        context,
        'connect',
        'ok',
        observeCommand(() => wallet.connect('bob')),
      );
      const afterConnect = [...notificationSequences];
      check(
        context,
        'initial-signing-result',
        ['ok', firstSignature],
        await observeSigning(wallet, new Uint8Array([10])),
      );
      check(
        context,
        'disconnect',
        'ok',
        observeCommand(() => wallet.disconnect()),
      );
      check(
        context,
        'disconnected-state',
        disconnected,
        stateSnapshot(wallet.state),
      );
      const afterDisconnect = [...notificationSequences];
      check(
        context,
        'redundant-disconnect',
        'ok',
        observeCommand(() => wallet.disconnect()),
      );
      const afterRedundantDisconnect = [...notificationSequences];
      check(
        context,
        'disconnected-signing-result',
        ['DISCONNECTED', null],
        await observeSigning(wallet, new Uint8Array([20])),
      );
      check(
        context,
        'disconnected-switch',
        'DISCONNECTED',
        observeCommand(() => wallet.switchAccount('alice')),
      );
      check(
        context,
        'state-before-reconnect',
        disconnected,
        stateSnapshot(wallet.state),
      );

      check(
        context,
        'reconnect',
        'ok',
        observeCommand(() => wallet.connect()),
      );
      check(context, 'reconnected-state', alice, stateSnapshot(wallet.state));
      const afterReconnect = [...notificationSequences];
      check(
        context,
        'reconnected-signing-result',
        ['ok', secondSignature],
        await observeSigning(wallet, new Uint8Array([30])),
      );
      check(
        context,
        'changes',
        [bob, disconnected, alice],
        changes.map(stateSnapshot),
      );
      check(
        context,
        'history',
        [
          [1, 'connect', 'bob', disconnected, bob, null, 'ok'],
          [2, 'signMessage', null, bob, bob, [10], 'ok'],
          [3, 'disconnect', null, bob, disconnected, null, 'ok'],
          [4, 'disconnect', null, disconnected, disconnected, null, 'ok'],
          [
            5,
            'signMessage',
            null,
            disconnected,
            disconnected,
            [20],
            'DISCONNECTED',
          ],
          [
            6,
            'switchAccount',
            'alice',
            disconnected,
            disconnected,
            null,
            'DISCONNECTED',
          ],
          [7, 'connect', null, disconnected, alice, null, 'ok'],
          [8, 'signMessage', null, alice, alice, [30], 'ok'],
        ],
        historySnapshot(wallet),
      );
      check(
        context,
        'notification-checkpoints',
        [[1], [1, 3], [1, 3], [1, 3, 7]],
        [
          afterConnect,
          afterDisconnect,
          afterRedundantDisconnect,
          afterReconnect,
        ],
      );
    },
    createWallet,
  );
}
