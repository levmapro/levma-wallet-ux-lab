import type {
  SolanaSignMessageFeature,
  SolanaSignMessageInput,
} from '@solana/wallet-standard-features';
import type { WalletAccount, WalletWithFeatures } from '@wallet-standard/base';
import type {
  StandardConnectFeature,
  StandardDisconnectFeature,
  StandardEventsFeature,
  StandardEventsListeners,
} from '@wallet-standard/features';
import { bytesEqual, ReadonlyWalletAccount } from '@wallet-standard/wallet';
import { SignatureRejectedError } from '../../wallet/message-signer.js';
import { createWalletMock } from '../../wallet/mock-wallet.js';
import { signingFixture, type FixtureAccountId } from './fixtures.js';

type DemoFeatures = StandardConnectFeature &
  StandardDisconnectFeature &
  StandardEventsFeature &
  SolanaSignMessageFeature;

type FixtureErrorCode =
  | 'DISPOSED'
  | 'REENTRANT'
  | 'DISCONNECTED'
  | 'UNAUTHORIZED_ACCOUNT'
  | 'UNSUPPORTED_INPUT_COUNT'
  | 'UNSUPPORTED_MESSAGE'
  | 'FIXTURE_MISMATCH';

class FixtureError extends Error {
  constructor(readonly code: FixtureErrorCode) {
    super(code);
    this.name = 'FixtureError';
  }
}

export interface ProviderSignCall {
  readonly id: number;
  readonly requestedAddress: string | null;
  readonly message: readonly number[] | null;
  admittedAccount: FixtureAccountId | null;
  mockSequence: number | null;
  outcome: 'pending' | 'approved' | 'rejected' | 'failed';
  delivery: 'pending' | 'delivered' | 'cancelled';
}

interface HeldSign {
  readonly callId: number;
  release(): void;
}

export interface FixtureOptions {
  readonly outcomes: readonly (FixtureAccountId | 'reject' | 'fail')[];
  readonly initialAccount?: FixtureAccountId;
}

const typedArrayName = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
)?.get;
const chain = 'solana:localnet';
const chains = Object.freeze([chain] as const);

function readMessage(value: unknown): Uint8Array | null {
  if (typedArrayName?.call(value) !== 'Uint8Array') return null;
  try {
    return new Uint8Array(value as Uint8Array);
  } catch {
    return null;
  }
}

function readAddress(account: WalletAccount | undefined): string | null {
  try {
    return typeof account?.address === 'string' ? account.address : null;
  } catch {
    return null;
  }
}

export function createSyntheticWallet({
  outcomes,
  initialAccount = 'alice',
}: FixtureOptions) {
  const vectors = {
    alice: signingFixture('alice'),
    bob: signingFixture('bob'),
  };
  function makeAccount(id: FixtureAccountId) {
    return new ReadonlyWalletAccount({
      ...vectors[id],
      chains,
      features: ['solana:signMessage'],
    });
  }
  const fixtureAccounts = {
    alice: makeAccount('alice'),
    bob: makeAccount('bob'),
  };
  const mock = createWalletMock({
    accounts: [{ id: 'alice' }, { id: 'bob' }],
    signingOutcomes: outcomes.map((entry) =>
      entry === 'reject' || entry === 'fail'
        ? { kind: entry }
        : { kind: 'approve', signature: vectors[entry].signature },
    ),
  });
  const listeners = new Set<{ listen: StandardEventsListeners['change'] }>();
  const calls: ProviderSignCall[] = [];
  const notifications: (readonly string[])[] = [];
  const gates = new Map<number, (released: boolean) => void>();
  const inFlight = new Set<Promise<unknown>>();
  let reservation: ((held: HeldSign | null) => void) | undefined;
  let authorized: FixtureAccountId | null = null;
  let accounts: readonly WalletAccount[] = Object.freeze([]);
  let publishing = false;
  let disposed = false;
  let cleanup: Promise<void> | undefined;

  function requireOpen() {
    if (disposed) throw new FixtureError('DISPOSED');
    if (publishing) throw new FixtureError('REENTRANT');
  }

  function authorize(id: FixtureAccountId | null) {
    if (authorized === id) return;
    authorized = id;
    accounts = Object.freeze(id === null ? [] : [fixtureAccounts[id]]);
    notifications.push(Object.freeze(accounts.map(({ address }) => address)));
    const change = Object.freeze({ accounts });
    publishing = true;
    try {
      for (const { listen } of [...listeners]) {
        try {
          void Promise.resolve(listen(change)).catch(() => undefined);
        } catch {
          // A listener cannot undo the committed authorization change.
        }
      }
    } finally {
      publishing = false;
    }
  }

  function claimGate(callId: number): Promise<boolean> | undefined {
    if (!reservation) return;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const admit = reservation;
    reservation = undefined;
    gates.set(callId, resolve);
    admit({
      callId,
      release() {
        gates.get(callId)?.(true);
        gates.delete(callId);
      },
    });
    return promise;
  }

  async function performSign(inputs: readonly SolanaSignMessageInput[]) {
    const input = inputs[0];
    const message = readMessage(input?.message);
    const call: ProviderSignCall = {
      id: calls.length + 1,
      requestedAddress: readAddress(input?.account),
      message: message && Object.freeze(Array.from(message)),
      admittedAccount: null,
      mockSequence: null,
      outcome: 'pending',
      delivery: 'pending',
    };
    calls.push(call);
    let response: { signature: Uint8Array } | { error: unknown };
    let gate: Promise<boolean> | undefined;
    try {
      requireOpen();
      if (inputs.length !== 1)
        throw new FixtureError('UNSUPPORTED_INPUT_COUNT');
      if (mock.state.status === 'disconnected')
        throw new FixtureError('DISCONNECTED');
      if (
        authorized === null ||
        input?.account !== fixtureAccounts[authorized]
      ) {
        throw new FixtureError('UNAUTHORIZED_ACCOUNT');
      }
      const account = authorized;
      const expected = vectors[account];
      if (!message || !bytesEqual(message, expected.message)) {
        throw new FixtureError('UNSUPPORTED_MESSAGE');
      }
      const signing = mock.signMessage(message);
      call.admittedAccount = account;
      call.mockSequence = mock.history.at(-1)?.sequence ?? null;
      gate = claimGate(call.id);
      const signature = await signing;
      if (!bytesEqual(signature, expected.signature)) {
        throw new FixtureError('FIXTURE_MISMATCH');
      }
      response = { signature };
      call.outcome = 'approved';
    } catch (error) {
      response = { error };
      call.outcome =
        error instanceof SignatureRejectedError ? 'rejected' : 'failed';
    }

    if (gate && !(await gate)) {
      call.delivery = 'cancelled';
      throw new FixtureError('DISPOSED');
    }
    call.delivery = 'delivered';
    if ('error' in response) throw response.error;
    return [
      {
        signedMessage: new Uint8Array(message!),
        signature: new Uint8Array(response.signature),
        signatureType: 'ed25519' as const,
      },
    ];
  }

  const features: DemoFeatures = {
    'standard:connect': Object.freeze({
      version: '1.0.0',
      async connect(input) {
        requireOpen();
        if (input?.silent && authorized === null) return { accounts };
        const target = authorized ?? initialAccount;
        if (mock.state.status === 'disconnected') mock.connect(target);
        authorize(target);
        return { accounts };
      },
    }),
    'standard:disconnect': Object.freeze({
      version: '1.0.0',
      async disconnect() {
        requireOpen();
        if (mock.state.status === 'connected') mock.disconnect();
      },
    }),
    'standard:events': Object.freeze({
      version: '1.0.0',
      on(event, listen) {
        if (disposed) throw new FixtureError('DISPOSED');
        if (event !== 'change') throw new TypeError('Unsupported event');
        const subscription = { listen };
        listeners.add(subscription);
        return () => {
          listeners.delete(subscription);
        };
      },
    }),
    'solana:signMessage': Object.freeze({
      version: '1.1.0',
      signMessage(...inputs) {
        const signing = performSign(inputs);
        inFlight.add(signing);
        const forget = () => {
          inFlight.delete(signing);
        };
        void signing.then(forget, forget);
        return signing;
      },
    }),
  };
  const wallet: WalletWithFeatures<DemoFeatures> = Object.freeze({
    version: '1.0.0',
    name: 'LevMa Synthetic Wallet',
    icon: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxIDEiPjxyZWN0IHdpZHRoPSIxIiBoZWlnaHQ9IjEiIGZpbGw9IiMyNTYzZWIiLz48L3N2Zz4=',
    chains,
    features: Object.freeze(features),
    get accounts() {
      return accounts;
    },
  });

  return {
    wallet,
    switchAccount(id: string): 'switched' | 'unchanged' | 'unknown-account' {
      requireOpen();
      if (id !== 'alice' && id !== 'bob') return 'unknown-account';
      if (authorized === id) return 'unchanged';
      mock.switchAccount(id);
      authorize(id);
      return 'switched';
    },
    withdrawAuthorization() {
      requireOpen();
      if (mock.state.status === 'connected') mock.disconnect();
      authorize(null);
    },
    holdNextSign() {
      requireOpen();
      if (reservation)
        throw new Error('A signing reservation is already waiting');
      const { promise, resolve } = Promise.withResolvers<HeldSign | null>();
      reservation = resolve;
      return {
        async waitForAdmission() {
          const held = await promise;
          if (!held) throw new FixtureError('DISPOSED');
          return held;
        },
      };
    },
    inspect() {
      return {
        authorized,
        sessionAccount: mock.state.activeAccount?.id ?? null,
        calls: calls.map((call) => ({ ...call })),
        notifications: notifications.slice(),
        heldCount: gates.size,
        reserved: reservation !== undefined,
        listenerCount: listeners.size,
        history: mock.history,
        disposed,
      };
    },
    dispose() {
      if (cleanup) return cleanup;
      disposed = true;
      listeners.clear();
      reservation?.(null);
      reservation = undefined;
      for (const settle of gates.values()) settle(false);
      gates.clear();
      authorized = null;
      accounts = Object.freeze([]);
      cleanup = Promise.allSettled([...inFlight]).then(() => {
        mock.reset();
      });
      return cleanup;
    },
  };
}

export type SyntheticWalletFixture = ReturnType<typeof createSyntheticWallet>;
