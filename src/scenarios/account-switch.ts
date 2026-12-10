import {
  check,
  historySnapshot,
  observeCommand,
  observeSigning,
  runWalletScenario,
  stateSnapshot,
  type WalletFactory,
} from './wallet-scenario.js';

export function runAccountSwitch(createWallet?: WalletFactory) {
  const firstSignature = Array<number>(64).fill(11);
  const secondSignature = Array<number>(64).fill(22);
  const disconnected = ['disconnected', null] as const;
  const alice = ['connected', 'alice'] as const;
  const bob = ['connected', 'bob'] as const;

  return runWalletScenario(
    'account-switch',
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
        observeCommand(() => wallet.connect('alice')),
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
        'switch',
        'ok',
        observeCommand(() => wallet.switchAccount('bob')),
      );
      check(context, 'state-after-switch', bob, stateSnapshot(wallet.state));
      const afterSwitch = [...notificationSequences];
      check(
        context,
        'unknown-switch',
        'UNKNOWN_ACCOUNT',
        observeCommand(() => wallet.switchAccount('absent')),
      );
      check(
        context,
        'state-after-unknown-switch',
        bob,
        stateSnapshot(wallet.state),
      );
      const afterUnknownSwitch = [...notificationSequences];
      check(
        context,
        'redundant-switch',
        'ok',
        observeCommand(() => wallet.switchAccount('bob')),
      );
      check(
        context,
        'state-after-redundant-switch',
        bob,
        stateSnapshot(wallet.state),
      );
      const afterRedundantSwitch = [...notificationSequences];
      check(
        context,
        'post-switch-signing-result',
        ['ok', secondSignature],
        await observeSigning(wallet, new Uint8Array([20])),
      );
      check(context, 'changes', [alice, bob], changes.map(stateSnapshot));
      check(
        context,
        'history',
        [
          [1, 'connect', 'alice', disconnected, alice, null, 'ok'],
          [2, 'signMessage', null, alice, alice, [10], 'ok'],
          [3, 'switchAccount', 'bob', alice, bob, null, 'ok'],
          [4, 'switchAccount', 'absent', bob, bob, null, 'UNKNOWN_ACCOUNT'],
          [5, 'switchAccount', 'bob', bob, bob, null, 'ok'],
          [6, 'signMessage', null, bob, bob, [20], 'ok'],
        ],
        historySnapshot(wallet),
      );
      check(
        context,
        'notification-checkpoints',
        [[1], [1, 3], [1, 3], [1, 3]],
        [afterConnect, afterSwitch, afterUnknownSwitch, afterRedundantSwitch],
      );
    },
    createWallet,
  );
}
