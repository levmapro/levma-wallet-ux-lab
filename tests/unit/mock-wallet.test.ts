import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import {
  createWalletMock,
  MockWalletError,
  SignatureRejectedError,
  type MockSignOutcome,
  type MockWallet,
  type MockWalletErrorCode,
  type MockWalletOptions,
  type MockWalletState,
} from '../../src/index.js';
import { createRejectedSignatureScenario } from '../../src/scenarios/rejected-signature.js';

const accounts = [{ id: 'alice', label: 'Alice' }, { id: 'bob' }];
const disconnected = { status: 'disconnected', activeAccount: null };
const message = new Uint8Array([0, 42, 255]);

function createMock(signingOutcomes?: readonly MockSignOutcome[]) {
  return createWalletMock({ accounts, signingOutcomes });
}

function approve(byte = 7): MockSignOutcome {
  return { kind: 'approve', signature: new Uint8Array(64).fill(byte) };
}

function mockError(code: MockWalletErrorCode) {
  return expect.objectContaining({ name: 'MockWalletError', code });
}

describe('wallet mock configuration', () => {
  it('starts disconnected and accepts labeled and unlabeled accounts', () => {
    const wallet = createMock([]);

    expect(wallet.state).toEqual(disconnected);
    expect(wallet.history).toEqual([]);
    wallet.connect('bob');
    expect(wallet.state).toEqual({
      status: 'connected',
      activeAccount: { id: 'bob' },
    });
  });

  it.each([
    ['missing options', undefined],
    ['missing accounts', {}],
    ['empty accounts', { accounts: [] }],
    ['empty account ID', { accounts: [{ id: '' }] }],
    ['non-string account ID', { accounts: [{ id: 1 }] }],
    ['duplicate account ID', { accounts: [{ id: 'alice' }, { id: 'alice' }] }],
    ['non-string account label', { accounts: [{ id: 'alice', label: 5 }] }],
    ['non-array outcomes', { accounts, signingOutcomes: null }],
    ['unknown outcome', { accounts, signingOutcomes: [{ kind: 'retry' }] }],
    ['missing signature', { accounts, signingOutcomes: [{ kind: 'approve' }] }],
    [
      'short signature',
      {
        accounts,
        signingOutcomes: [{ kind: 'approve', signature: new Uint8Array(63) }],
      },
    ],
    [
      'long signature',
      {
        accounts,
        signingOutcomes: [{ kind: 'approve', signature: new Uint8Array(65) }],
      },
    ],
    [
      'wrong signature array type',
      {
        accounts,
        signingOutcomes: [
          { kind: 'approve', signature: new Uint8ClampedArray(64) },
        ],
      },
    ],
  ])('rejects %s at creation', (_case, input) => {
    const create = () => createWalletMock(input as MockWalletOptions);

    expect(create).toThrow(MockWalletError);
    expect(create).toThrow(mockError('INVALID_CONFIG'));
  });
});

describe('wallet mock state', () => {
  it('connects, switches, disconnects, and reconnects to the first account by default', () => {
    const wallet = createMock();

    wallet.connect();
    expect(wallet.state.activeAccount).toEqual(accounts[0]);
    wallet.switchAccount('bob');
    expect(wallet.state.activeAccount).toEqual(accounts[1]);
    wallet.disconnect();
    expect(wallet.state).toEqual(disconnected);
    wallet.connect();
    expect(wallet.state.activeAccount).toEqual(accounts[0]);
  });

  it('records idempotent operations without publishing changes', () => {
    const wallet = createMock();
    wallet.connect('bob');
    const listener = vi.fn();
    wallet.onChange(listener);

    wallet.connect();
    wallet.connect('bob');
    wallet.switchAccount('bob');
    expect(wallet.state.activeAccount).toEqual(accounts[1]);
    wallet.disconnect();
    wallet.disconnect();

    expect(listener).toHaveBeenCalledExactlyOnceWith(disconnected);
    expect(
      wallet.history.map(({ operation, result, before, after }) => [
        operation,
        result,
        before === after,
      ]),
    ).toEqual([
      ['connect', 'ok', false],
      ['connect', 'ok', true],
      ['connect', 'ok', true],
      ['switchAccount', 'ok', true],
      ['disconnect', 'ok', false],
      ['disconnect', 'ok', true],
    ]);
  });

  it('records invalid transitions with stable codes and leaves wallet state intact', () => {
    const wallet = createMock();
    const listener = vi.fn();
    wallet.onChange(listener);

    expect(() => wallet.connect('absent')).toThrow(
      mockError('UNKNOWN_ACCOUNT'),
    );
    expect(() => wallet.switchAccount('bob')).toThrow(
      mockError('DISCONNECTED'),
    );
    wallet.connect();
    expect(() => wallet.connect('bob')).toThrow(mockError('ALREADY_CONNECTED'));
    expect(() => wallet.connect('absent')).toThrow(
      mockError('ALREADY_CONNECTED'),
    );
    expect(() => wallet.switchAccount('absent')).toThrow(
      mockError('UNKNOWN_ACCOUNT'),
    );

    expect(wallet.state.activeAccount).toEqual(accounts[0]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(
      wallet.history.map(({ sequence, requestedAccountId, result }) => [
        sequence,
        requestedAccountId,
        result,
      ]),
    ).toEqual([
      [1, 'absent', 'UNKNOWN_ACCOUNT'],
      [2, 'bob', 'DISCONNECTED'],
      [3, undefined, 'ok'],
      [4, 'bob', 'ALREADY_CONNECTED'],
      [5, 'absent', 'ALREADY_CONNECTED'],
      [6, 'absent', 'UNKNOWN_ACCOUNT'],
    ]);
    expect(
      wallet.history
        .filter(({ result }) => result !== 'ok')
        .every(({ before, after }) => before === after),
    ).toBe(true);
  });
});

describe('wallet mock signing', () => {
  it('captures the outcome discriminant once and records the validated rejection', async () => {
    let reads = 0;
    const fixture: MockSignOutcome = {
      get kind(): 'reject' | 'approve' {
        return ++reads === 1 ? 'reject' : 'approve';
      },
      signature: new Uint8Array(64).fill(5),
    };
    const wallet = createMock([fixture]);
    wallet.connect();

    await expect(wallet.signMessage(message)).rejects.toThrow(
      SignatureRejectedError,
    );
    expect(reads).toBe(1);
    expect(wallet.history.at(-1)).toMatchObject({
      operation: 'signMessage',
      result: 'rejected',
    });
  });

  it('consumes approval, rejection, and failure in order, then reports exhaustion', async () => {
    const wallet = createMock([
      approve(),
      { kind: 'reject' },
      { kind: 'fail' },
    ]);
    wallet.connect();
    const listener = vi.fn();
    wallet.onChange(listener);

    await expect(wallet.signMessage(message)).resolves.toEqual(
      new Uint8Array(64).fill(7),
    );
    await expect(wallet.signMessage(message)).rejects.toThrow(
      SignatureRejectedError,
    );
    await expect(wallet.signMessage(message)).rejects.toMatchObject(
      mockError('SIGNING_FAILED'),
    );
    await expect(wallet.signMessage(message)).rejects.toMatchObject(
      mockError('SIGNING_OUTCOMES_EXHAUSTED'),
    );
    await expect(wallet.signMessage(message)).rejects.toMatchObject(
      mockError('SIGNING_OUTCOMES_EXHAUSTED'),
    );

    expect(listener).not.toHaveBeenCalled();
    expect(
      wallet.history.slice(1).map((call) => [call.message, call.result]),
    ).toEqual([
      [[0, 42, 255], 'ok'],
      [[0, 42, 255], 'rejected'],
      [[0, 42, 255], 'SIGNING_FAILED'],
      [[0, 42, 255], 'SIGNING_OUTCOMES_EXHAUSTED'],
      [[0, 42, 255], 'SIGNING_OUTCOMES_EXHAUSTED'],
    ]);
  });

  it('uses an empty signing sequence when outcomes are omitted', async () => {
    const wallet = createMock();
    wallet.connect();

    await expect(wallet.signMessage(message)).rejects.toMatchObject(
      mockError('SIGNING_OUTCOMES_EXHAUSTED'),
    );
  });

  it('preserves the cursor on invalid and disconnected calls and accepts empty messages', async () => {
    const wallet = createMock([approve()]);
    const invalid = new Uint16Array([42]) as unknown as Uint8Array;
    const detached = new Uint8Array([42]);
    structuredClone(detached.buffer, { transfer: [detached.buffer] });

    await expect(wallet.signMessage(message)).rejects.toMatchObject(
      mockError('DISCONNECTED'),
    );
    await expect(wallet.signMessage(invalid)).rejects.toMatchObject(
      mockError('DISCONNECTED'),
    );
    wallet.connect();
    await expect(wallet.signMessage(invalid)).rejects.toMatchObject(
      mockError('INVALID_MESSAGE'),
    );
    await expect(wallet.signMessage(detached)).rejects.toMatchObject(
      mockError('INVALID_MESSAGE'),
    );
    await expect(wallet.signMessage(new Uint8Array())).resolves.toEqual(
      new Uint8Array(64).fill(7),
    );
    expect(wallet.history.map(({ message }) => message)).toEqual([
      [0, 42, 255],
      undefined,
      undefined,
      undefined,
      undefined,
      [],
    ]);
  });

  it('accepts a Uint8Array from another realm and rejects a spoofed typed array', async () => {
    const wallet = createMock([approve()]);
    const spoof = Object.defineProperty(
      new Uint16Array([42]),
      Symbol.toStringTag,
      {
        value: 'Uint8Array',
      },
    ) as unknown as Uint8Array;
    const otherRealm = runInNewContext('new Uint8Array([5, 6])') as Uint8Array;
    wallet.connect();

    await expect(wallet.signMessage(spoof)).rejects.toMatchObject(
      mockError('INVALID_MESSAGE'),
    );
    await expect(wallet.signMessage(otherRealm)).resolves.toEqual(
      new Uint8Array(64).fill(7),
    );
    expect(wallet.history.at(-1)?.message).toEqual([5, 6]);
  });

  it('captures account, bytes, outcome and history in invocation order before settling', async () => {
    const wallet = createMock([approve(1), approve(2), { kind: 'reject' }]);
    wallet.connect();
    const first = wallet.signMessage(new Uint8Array([10]));
    wallet.switchAccount('bob');
    const second = wallet.signMessage(new Uint8Array([20]));
    const third = wallet.signMessage(new Uint8Array([30]));
    const settled = Promise.allSettled([third, second, first]);
    wallet.disconnect();

    expect(
      wallet.history
        .filter(({ operation }) => operation === 'signMessage')
        .map(({ sequence, before, message, result }) => [
          sequence,
          before.activeAccount?.id,
          message,
          result,
        ]),
    ).toEqual([
      [2, 'alice', [10], 'ok'],
      [4, 'bob', [20], 'ok'],
      [5, 'bob', [30], 'rejected'],
    ]);
    expect(await settled).toEqual([
      { status: 'rejected', reason: expect.any(SignatureRejectedError) },
      { status: 'fulfilled', value: new Uint8Array(64).fill(2) },
      { status: 'fulfilled', value: new Uint8Array(64).fill(1) },
    ]);
    wallet.connect();
    await expect(wallet.signMessage(message)).rejects.toMatchObject(
      mockError('SIGNING_OUTCOMES_EXHAUSTED'),
    );
  });
});

describe('wallet mock notifications', () => {
  it('commits state and history before ordered delivery and defers subscription changes', () => {
    const wallet = createMock();
    const observations: unknown[] = [];
    const observe = (label: string, snapshot: MockWalletState) => {
      observations.push([
        label,
        snapshot.activeAccount?.id,
        wallet.state === snapshot,
        wallet.history.at(-1)?.sequence,
      ]);
    };

    const unsubscribeFirst = wallet.onChange((snapshot) => {
      observe('first', snapshot);
      unsubscribeFirst();
      unsubscribeSecond();
      unsubscribeSecond();
      wallet.onChange((next) => observe('third', next));
    });
    const unsubscribeSecond = wallet.onChange((snapshot) =>
      observe('second', snapshot),
    );

    wallet.connect();
    wallet.switchAccount('bob');
    wallet.disconnect();
    expect(observations).toEqual([
      ['first', 'alice', true, 1],
      ['second', 'alice', true, 1],
      ['third', 'bob', true, 2],
      ['third', undefined, true, 3],
    ]);
  });

  it('treats each registration separately even for the same listener', () => {
    const wallet = createMock();
    const listener = vi.fn();
    const unsubscribeFirst = wallet.onChange(listener);
    const unsubscribeSecond = wallet.onChange(listener);

    wallet.connect();
    unsubscribeFirst();
    wallet.switchAccount('bob');
    unsubscribeSecond();
    wallet.disconnect();

    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('contains synchronous throws and returned promise rejections', async () => {
    const wallet = createMock();
    const observations: string[] = [];
    wallet.onChange(() => {
      throw new Error('test listener failure');
    });
    wallet.onChange(async () => {
      observations.push('async listener started');
      await Promise.resolve();
      observations.push('async listener continued');
      throw new Error('test listener rejection');
    });
    wallet.onChange(() => observations.push('last listener'));

    wallet.connect();
    expect(observations).toEqual(['async listener started', 'last listener']);
    expect(wallet.history[0].result).toBe('ok');
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(observations).toEqual([
      'async listener started',
      'last listener',
      'async listener continued',
    ]);
  });

  it('rejects reentrant commands, including reset, before they can change state or history', async () => {
    const wallet = createMock([approve()]);
    const errors: unknown[] = [];
    let nestedSigning: Promise<Uint8Array> | undefined;
    const unsubscribe = wallet.onChange(() => {
      for (const command of [
        () => wallet.connect(),
        () => wallet.disconnect(),
        () => wallet.switchAccount('bob'),
        () => wallet.reset(),
      ]) {
        try {
          command();
        } catch (error) {
          errors.push(error);
        }
      }
      nestedSigning = wallet.signMessage(message);
      return nestedSigning;
    });

    wallet.connect();
    unsubscribe();
    expect(errors).toHaveLength(4);
    for (const error of errors) {
      expect(error).toBeInstanceOf(MockWalletError);
      expect(error).toMatchObject(mockError('REENTRANT_CALL'));
    }
    await expect(nestedSigning).rejects.toMatchObject(
      mockError('REENTRANT_CALL'),
    );
    expect(wallet.state.activeAccount).toEqual(accounts[0]);
    expect(wallet.history.map(({ operation }) => operation)).toEqual([
      'connect',
    ]);
    await expect(wallet.signMessage(message)).resolves.toEqual(
      new Uint8Array(64).fill(7),
    );
  });
});

describe('wallet mock isolation and replay', () => {
  it('isolates caller-owned inputs, signature results, and nested snapshots', async () => {
    const account = { id: 'alice', label: 'Alice' };
    const inputAccounts = [account];
    const signature = new Uint8Array(64).fill(7);
    const approval: { kind: 'approve'; signature: Uint8Array } = {
      kind: 'approve',
      signature,
    };
    const signingOutcomes: MockSignOutcome[] = [approval];
    const wallet = createWalletMock({
      accounts: inputAccounts,
      signingOutcomes,
    });
    const listener = vi.fn<(state: MockWalletState) => void>();
    wallet.onChange(listener);

    account.id = 'changed';
    account.label = 'Changed';
    inputAccounts.length = 0;
    signature.fill(1);
    approval.signature = new Uint8Array(64).fill(2);
    signingOutcomes[0] = { kind: 'reject' };

    wallet.connect();
    const input = new Uint8Array([3, 5]);
    const signing = wallet.signMessage(input);
    input.fill(9);
    const result = await signing;
    expect(result).toEqual(new Uint8Array(64).fill(7));
    result.fill(8);

    const [snapshot] = listener.mock.calls[0];
    const history = wallet.history;
    expect(snapshot.activeAccount).toEqual({ id: 'alice', label: 'Alice' });
    expect(history[1].message).toEqual([3, 5]);
    expect(Reflect.set(wallet.state, 'status', 'disconnected')).toBe(false);
    expect(Reflect.set(snapshot.activeAccount!, 'id', 'changed')).toBe(false);
    expect(Reflect.set(history, 'length', 0)).toBe(false);
    expect(Reflect.set(history[0], 'sequence', 99)).toBe(false);
    expect(
      Reflect.set(history[0].after.activeAccount!, 'label', 'Changed'),
    ).toBe(false);
    expect(Reflect.set(history[1].message!, '0', 9)).toBe(false);

    wallet.reset();
    wallet.connect();
    await expect(wallet.signMessage(message)).resolves.toEqual(
      new Uint8Array(64).fill(7),
    );
    expect(history[1].message).toEqual([3, 5]);
    expect(snapshot.activeAccount).toEqual({ id: 'alice', label: 'Alice' });
  });

  it('keeps state, cursors, history, and listeners independent between instances', async () => {
    const outcomes = [approve(7), approve(8), approve(9)];
    const first = createMock(outcomes);
    const second = createMock(outcomes);
    const listener = vi.fn();
    second.onChange(listener);

    first.connect('bob');
    await expect(first.signMessage(message)).resolves.toEqual(
      new Uint8Array(64).fill(7),
    );
    expect(second.state).toEqual(disconnected);
    expect(second.history).toEqual([]);
    expect(listener).not.toHaveBeenCalled();
    second.connect('alice');
    await expect(second.signMessage(message)).resolves.toEqual(
      new Uint8Array(64).fill(7),
    );
    const secondHistory = second.history;
    await expect(first.signMessage(message)).resolves.toEqual(
      new Uint8Array(64).fill(8),
    );
    expect(second.history).toEqual(secondHistory);

    first.reset();
    expect(first.state).toEqual(disconnected);
    expect(first.history).toEqual([]);
    expect(second.state.activeAccount).toEqual(accounts[0]);
    expect(second.history).toEqual(secondHistory);
    await expect(second.signMessage(message)).resolves.toEqual(
      new Uint8Array(64).fill(8),
    );
    first.connect('bob');
    await expect(first.signMessage(message)).resolves.toEqual(
      new Uint8Array(64).fill(7),
    );
    await expect(second.signMessage(message)).resolves.toEqual(
      new Uint8Array(64).fill(9),
    );
    expect(first.history.map(({ sequence }) => sequence)).toEqual([1, 2]);
    expect(second.history.map(({ sequence }) => sequence)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('silently resets history and subscriptions and replays the creation script', async () => {
    const wallet = createMock([approve(), { kind: 'reject' }]);
    const listener = vi.fn();
    const unsubscribe = wallet.onChange(listener);

    async function run(mock: MockWallet) {
      mock.connect();
      mock.switchAccount('bob');
      await expect(mock.signMessage(message)).resolves.toEqual(
        new Uint8Array(64).fill(7),
      );
      await expect(mock.signMessage(message)).rejects.toThrow(
        SignatureRejectedError,
      );
      return mock.history;
    }

    const firstRun = await run(wallet);
    wallet.reset();
    expect(wallet.state).toEqual(disconnected);
    expect(wallet.history).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(2);
    const newListener = vi.fn();
    wallet.onChange(newListener);

    expect(await run(wallet)).toEqual(firstRun);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(newListener.mock.calls).toEqual(listener.mock.calls);
    unsubscribe();
    wallet.disconnect();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(newListener).toHaveBeenCalledTimes(3);
  });

  it('runs the existing rejection scenario against the mock with identical results after reset', async () => {
    const wallet = createMock([{ kind: 'reject' }]);
    const signMessage = vi.spyOn(wallet, 'signMessage');
    const scenario = createRejectedSignatureScenario(wallet);
    const expected = new TextEncoder().encode(
      'LevMa Wallet UX Lab test message',
    );
    expect(scenario.id).toBe('rejected-signature');

    wallet.connect();
    await expect(scenario.run()).resolves.toBe('rejected');
    expect(signMessage).toHaveBeenCalledExactlyOnceWith(expected);
    const firstRun = wallet.history;
    expect(
      firstRun.filter(({ operation }) => operation === 'signMessage'),
    ).toEqual([
      expect.objectContaining({
        message: Array.from(expected),
        result: 'rejected',
      }),
    ]);

    wallet.reset();
    signMessage.mockClear();
    wallet.connect();
    await expect(scenario.run()).resolves.toBe('rejected');
    expect(signMessage).toHaveBeenCalledExactlyOnceWith(expected);
    expect(wallet.history).toEqual(firstRun);
  });
});
