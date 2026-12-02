import {
  type MessageSigner,
  SignatureRejectedError,
} from './message-signer.js';

export interface MockWalletAccount {
  readonly id: string;
  readonly label?: string;
}

export type MockWalletState =
  | { readonly status: 'disconnected'; readonly activeAccount: null }
  | { readonly status: 'connected'; readonly activeAccount: MockWalletAccount };

export type MockSignOutcome =
  | { readonly kind: 'approve'; readonly signature: Uint8Array }
  | { readonly kind: 'reject' }
  | { readonly kind: 'fail' };

export interface MockWalletOptions {
  readonly accounts: readonly MockWalletAccount[];
  readonly signingOutcomes?: readonly MockSignOutcome[];
}

const errorMessages = Object.freeze({
  INVALID_CONFIG: 'The wallet mock configuration is invalid.',
  DISCONNECTED: 'The wallet mock is disconnected.',
  UNKNOWN_ACCOUNT: 'The account ID is not in the wallet mock configuration.',
  ALREADY_CONNECTED: 'Use switchAccount to change the active account.',
  INVALID_MESSAGE: 'The message must be a readable Uint8Array.',
  SIGNING_OUTCOMES_EXHAUSTED: 'The wallet mock has no signing outcomes left.',
  SIGNING_FAILED: 'The wallet mock encountered a scripted signing failure.',
  REENTRANT_CALL: 'Wallet mock commands cannot run during change notification.',
});

export type MockWalletErrorCode = keyof typeof errorMessages;

export class MockWalletError extends Error {
  readonly #code: MockWalletErrorCode;

  constructor(code: MockWalletErrorCode) {
    super(errorMessages[code]);
    this.name = 'MockWalletError';
    this.#code = code;
  }

  get code(): MockWalletErrorCode {
    return this.#code;
  }
}

export interface MockWalletCall {
  readonly sequence: number;
  readonly operation:
    'connect' | 'disconnect' | 'switchAccount' | 'signMessage';
  readonly before: MockWalletState;
  readonly after: MockWalletState;
  readonly requestedAccountId?: string;
  readonly message?: readonly number[];
  readonly result: 'ok' | 'rejected' | MockWalletErrorCode;
}

export interface MockWallet extends MessageSigner {
  readonly state: MockWalletState;
  readonly history: readonly MockWalletCall[];
  connect(accountId?: string): void;
  disconnect(): void;
  switchAccount(accountId: string): void;
  onChange(listener: (state: MockWalletState) => void): () => void;
  reset(): void;
}

type CallInput = Pick<
  MockWalletCall,
  'operation' | 'requestedAccountId' | 'message'
>;

export function createWalletMock(options: MockWalletOptions): MockWallet {
  const accounts = copyAccounts(options?.accounts);
  const defaultAccount = accounts.values().next().value;
  if (!defaultAccount) throw new MockWalletError('INVALID_CONFIG');

  const signingOutcomes = copySigningOutcomes(options.signingOutcomes);
  const disconnected: MockWalletState = Object.freeze({
    status: 'disconnected',
    activeAccount: null,
  });
  const history: MockWalletCall[] = [];
  const subscriptions = new Set<{
    listener: (state: MockWalletState) => void;
  }>();
  let state: MockWalletState = disconnected;
  let signingCursor = 0;
  let notifying = false;

  function guardCommand(): void {
    if (notifying) throw new MockWalletError('REENTRANT_CALL');
  }

  function record(
    call: CallInput,
    result: MockWalletCall['result'],
    after = state,
  ): void {
    const before = state;
    state = after;
    history.push(
      Object.freeze({
        ...call,
        sequence: history.length + 1,
        before,
        after,
        result,
      }),
    );
    if (before === after) return;

    notifying = true;
    try {
      for (const { listener } of [...subscriptions]) {
        try {
          // A void callback can still return a promise at runtime.
          const returned: unknown = listener(after);
          if (returned !== undefined) {
            void Promise.resolve(returned).catch(() => undefined);
          }
        } catch {
          // A listener failure must not change the result of a committed call.
        }
      }
    } finally {
      notifying = false;
    }
  }

  function fail(call: CallInput, code: MockWalletErrorCode): never {
    record(call, code);
    throw new MockWalletError(code);
  }

  function selectAccount(call: CallInput, account: MockWalletAccount): void {
    const after =
      state.activeAccount === account
        ? state
        : Object.freeze({
            status: 'connected' as const,
            activeAccount: account,
          });
    record(call, 'ok', after);
  }

  return {
    get state() {
      return state;
    },
    get history() {
      return Object.freeze(history.slice());
    },
    connect(accountId) {
      guardCommand();
      const call: CallInput = {
        operation: 'connect',
        ...requestedAccount(accountId),
      };
      if (state.status === 'connected') {
        if (accountId !== undefined && accountId !== state.activeAccount.id) {
          fail(call, 'ALREADY_CONNECTED');
        }
        record(call, 'ok');
        return;
      }

      const account =
        accountId === undefined ? defaultAccount : accounts.get(accountId);
      if (!account) fail(call, 'UNKNOWN_ACCOUNT');
      selectAccount(call, account);
    },
    disconnect() {
      guardCommand();
      record({ operation: 'disconnect' }, 'ok', disconnected);
    },
    switchAccount(accountId) {
      guardCommand();
      const call: CallInput = {
        operation: 'switchAccount',
        ...requestedAccount(accountId),
      };
      if (state.status === 'disconnected') fail(call, 'DISCONNECTED');
      const account = accounts.get(accountId);
      if (!account) fail(call, 'UNKNOWN_ACCOUNT');
      selectAccount(call, account);
    },
    async signMessage(message) {
      guardCommand();
      const bytes = copyBytes(message);
      const call: CallInput = {
        operation: 'signMessage',
        ...(bytes && { message: Object.freeze(Array.from(bytes)) }),
      };
      if (state.status === 'disconnected') fail(call, 'DISCONNECTED');
      if (!bytes) fail(call, 'INVALID_MESSAGE');
      const outcome = signingOutcomes[signingCursor];
      if (!outcome) fail(call, 'SIGNING_OUTCOMES_EXHAUSTED');

      signingCursor += 1;
      switch (outcome.kind) {
        case 'approve':
          record(call, 'ok');
          return new Uint8Array(outcome.signature);
        case 'reject':
          record(call, 'rejected');
          throw new SignatureRejectedError();
        case 'fail':
          fail(call, 'SIGNING_FAILED');
      }
    },
    onChange(listener) {
      const subscription = { listener };
      subscriptions.add(subscription);
      return () => {
        subscriptions.delete(subscription);
      };
    },
    reset() {
      guardCommand();
      state = disconnected;
      signingCursor = 0;
      history.length = 0;
      subscriptions.clear();
    },
  };
}

function requestedAccount(accountId: string | undefined) {
  return typeof accountId === 'string' ? { requestedAccountId: accountId } : {};
}

function copyAccounts(input: readonly MockWalletAccount[] | undefined) {
  if (!Array.isArray(input)) throw new MockWalletError('INVALID_CONFIG');

  const accounts = new Map<string, MockWalletAccount>();
  for (const account of input) {
    const id = account?.id;
    const label = account?.label;
    if (
      typeof id !== 'string' ||
      id.length === 0 ||
      accounts.has(id) ||
      (label !== undefined && typeof label !== 'string')
    ) {
      throw new MockWalletError('INVALID_CONFIG');
    }
    accounts.set(
      id,
      Object.freeze(label === undefined ? { id } : { id, label }),
    );
  }
  return accounts;
}

function copySigningOutcomes(input: readonly MockSignOutcome[] = []) {
  if (!Array.isArray(input)) throw new MockWalletError('INVALID_CONFIG');

  const outcomes: MockSignOutcome[] = [];
  for (const outcome of input) {
    const kind = outcome?.kind;
    switch (kind) {
      case 'approve': {
        const signature = copyBytes(outcome.signature);
        if (signature?.length !== 64)
          throw new MockWalletError('INVALID_CONFIG');
        outcomes.push({ kind, signature });
        break;
      }
      case 'reject':
      case 'fail':
        outcomes.push({ kind });
        break;
      default:
        throw new MockWalletError('INVALID_CONFIG');
    }
  }
  return outcomes;
}

// The intrinsic getter recognizes typed arrays across realms and ignores spoofed tags.
const getTypedArrayName = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
)?.get;

function copyBytes(value: unknown): Uint8Array | undefined {
  if (getTypedArrayName?.call(value) !== 'Uint8Array') return undefined;
  try {
    return new Uint8Array(value as Uint8Array);
  } catch {
    // Detached and out-of-bounds views cannot be copied.
    return undefined;
  }
}
