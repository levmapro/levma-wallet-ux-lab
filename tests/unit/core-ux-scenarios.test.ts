import { describe, expect, it, vi } from 'vitest';
import {
  createWalletMock,
  MockWalletError,
  runAccountSwitchScenario,
  runSignatureRejectionUxScenario,
  runWalletDisconnectionScenario,
  SignatureRejectedError,
} from '../../src/index.js';
import { runAccountSwitch } from '../../src/scenarios/account-switch.js';
import { runSignatureRejectionUx } from '../../src/scenarios/signature-rejection-ux.js';
import { runWalletDisconnection } from '../../src/scenarios/wallet-disconnection.js';
import { runWalletScenario } from '../../src/scenarios/wallet-scenario.js';

describe('core UX scenarios', () => {
  it.each([
    {
      run: runSignatureRejectionUxScenario,
      id: 'signature-rejection-ux',
      checkId: 'first-signing-result',
      observed: ['rejected', null],
      checkCount: 10,
    },
    {
      run: runAccountSwitchScenario,
      id: 'account-switch',
      checkId: 'changes',
      observed: [
        ['connected', 'alice'],
        ['connected', 'bob'],
      ],
      checkCount: 12,
    },
    {
      run: runWalletDisconnectionScenario,
      id: 'wallet-disconnection',
      checkId: 'changes',
      observed: [
        ['connected', 'bob'],
        ['disconnected', null],
        ['connected', 'alice'],
      ],
      checkCount: 14,
    },
  ])(
    'passes $id with repeatable evidence in sequential and concurrent runs',
    async ({ run, id, checkId, observed, checkCount }) => {
      const first = await run();
      expect(first).toMatchObject({ id, scope: 'wallet', status: 'passed' });
      expect(first.checks).toHaveLength(checkCount);
      expect(first.checks).toContainEqual({
        id: checkId,
        expected: observed,
        observed,
        passed: true,
      });
      const [second, third] = await Promise.all([run(), run()]);
      expect(second).toEqual(first);
      expect(third).toEqual(first);
      expect(second.checks).not.toBe(third.checks);
    },
  );

  it.each(['approve', 'fail'] as const)(
    'rejects a false pass when the first signing outcome is %s',
    async (kind) => {
      const result = await runSignatureRejectionUx((options) =>
        createWalletMock({
          ...options,
          signingOutcomes: [
            kind === 'approve'
              ? { kind, signature: new Uint8Array(64).fill(7) }
              : { kind },
            ...options.signingOutcomes!.slice(1),
          ],
        }),
      );

      expect(result.status).toBe('assertion-failed');
      expect(result.checks).toContainEqual(
        expect.objectContaining({
          id: 'first-signing-result',
          passed: false,
          observed:
            kind === 'approve'
              ? ['ok', Array(64).fill(7)]
              : ['SIGNING_FAILED', null],
        }),
      );
    },
  );

  it('keeps expected retry bytes independent of the fixture passed to setup', async () => {
    const result = await runSignatureRejectionUx((options) => {
      const outcome = options.signingOutcomes?.[1];
      if (outcome?.kind !== 'approve')
        throw new Error('Expected approval fixture');
      outcome.signature.fill(99);
      return createWalletMock(options);
    });
    expect(result.status).toBe('assertion-failed');
    expect(result.checks).toContainEqual({
      id: 'retry-result',
      expected: ['ok', Array(64).fill(7)],
      observed: ['ok', Array(64).fill(99)],
      passed: false,
    });
  });

  it('rejects a delayed switch notification even when its payload and final order are correct', async () => {
    const result = await runAccountSwitch((options) => {
      const wallet = createWalletMock(options);
      const subscribe = wallet.onChange;
      vi.spyOn(wallet, 'onChange').mockImplementation((listener) =>
        subscribe((state) => {
          if (state.activeAccount?.id === 'bob')
            queueMicrotask(() => listener(state));
          else listener(state);
        }),
      );
      return wallet;
    });
    expect(result.status).toBe('assertion-failed');
    expect(result.checks.find(({ id }) => id === 'changes')?.passed).toBe(true);
    expect(
      result.checks.filter(({ passed }) => !passed).map(({ id }) => id),
    ).toEqual(['notification-checkpoints']);
  });

  it('detects an unintended retry before the explicit retry checkpoint', async () => {
    const result = await runSignatureRejectionUx((options) => {
      const wallet = createWalletMock(options);
      const signMessage = wallet.signMessage;
      vi.spyOn(wallet, 'signMessage').mockImplementationOnce(
        async (message) => {
          try {
            return await signMessage(message);
          } catch (error) {
            if (!(error instanceof SignatureRejectedError)) throw error;
            await signMessage(message);
            throw error;
          }
        },
      );
      return wallet;
    });
    expect(result.status).toBe('assertion-failed');
    expect(result.checks).toContainEqual(
      expect.objectContaining({
        id: 'history-before-retry',
        passed: false,
      }),
    );
  });

  it('detects stale post-switch attribution even if the state and events show bob', async () => {
    const result = await runAccountSwitch((options) => {
      const wallet = createWalletMock(options);
      const readHistory = Object.getOwnPropertyDescriptor(
        wallet,
        'history',
      )!.get!.bind(wallet) as () => typeof wallet.history;
      vi.spyOn(wallet, 'history', 'get').mockImplementation(() =>
        readHistory().map((entry) =>
          entry.sequence === 6
            ? {
                ...entry,
                before: { status: 'connected', activeAccount: { id: 'alice' } },
              }
            : entry,
        ),
      );
      return wallet;
    });

    expect(result.status).toBe('assertion-failed');
    expect(
      result.checks.filter(({ passed }) => !passed).map(({ id }) => id),
    ).toEqual(['history']);
  });

  it('detects a missing account-switch notification with otherwise valid history', async () => {
    const result = await runAccountSwitch((options) => {
      const wallet = createWalletMock(options);
      const subscribe = wallet.onChange;
      vi.spyOn(wallet, 'onChange').mockImplementation((listener) =>
        subscribe((state) => {
          if (state.activeAccount?.id !== 'bob') listener(state);
        }),
      );
      return wallet;
    });

    expect(result.status).toBe('assertion-failed');
    expect(
      result.checks.filter(({ passed }) => !passed).map(({ id }) => id),
    ).toEqual(['changes', 'notification-checkpoints']);
  });

  it('detects signing success while disconnected even if history reports a rejection', async () => {
    const result = await runWalletDisconnection((options) => {
      const wallet = createWalletMock(options);
      const signMessage = wallet.signMessage;
      vi.spyOn(wallet, 'signMessage').mockImplementation(async (message) => {
        if (message[0] !== 20) return signMessage(message);
        await signMessage(message).catch((error: unknown) => {
          if (
            !(error instanceof MockWalletError) ||
            error.code !== 'DISCONNECTED'
          )
            throw error;
        });
        return new Uint8Array(64).fill(99);
      });
      return wallet;
    });

    expect(result.status).toBe('assertion-failed');
    expect(
      result.checks.filter(({ passed }) => !passed).map(({ id }) => id),
    ).toEqual(['disconnected-signing-result']);
  });

  it.each(['rewound', 'advanced'] as const)(
    'detects a %s signing cursor on reconnect',
    async (fault) => {
      const result = await runWalletDisconnection((options) => {
        const wallet = createWalletMock(options);
        const signMessage = wallet.signMessage;
        vi.spyOn(wallet, 'signMessage').mockImplementation((message) => {
          if (message[0] !== 30) return signMessage(message);
          return fault === 'rewound'
            ? Promise.resolve(new Uint8Array(64).fill(11))
            : Promise.reject(new MockWalletError('SIGNING_OUTCOMES_EXHAUSTED'));
        });
        return wallet;
      });

      expect(result.status).toBe('assertion-failed');
      expect(result.checks).toContainEqual(
        expect.objectContaining({
          id: 'reconnected-signing-result',
          passed: false,
        }),
      );
    },
  );

  it('reports an unexpected signer exception separately from rejection', async () => {
    const result = await runSignatureRejectionUx((options) => {
      const wallet = createWalletMock(options);
      vi.spyOn(wallet, 'signMessage').mockRejectedValue(
        new Error('unclassified provider error'),
      );
      return wallet;
    });

    expect(result).toMatchObject({
      status: 'error',
      checks: [{ id: 'connect', passed: true }],
      errors: [
        {
          phase: 'execute',
          operation: 'runScenario',
          message: 'unclassified provider error',
        },
      ],
    });
  });
});

describe('wallet scenario lifecycle', () => {
  const options = { accounts: [{ id: 'alice' }] };

  it('does not pass without recorded checks', async () => {
    const result = await runWalletScenario(
      'account-switch',
      options,
      async () => {},
    );
    expect(result).toMatchObject({ status: 'assertion-failed', checks: [] });
  });

  it('rejects a partial run even when every recorded checkpoint passes', async () => {
    const result = await runWalletScenario(
      'account-switch',
      options,
      async ({ record }) => {
        record({ id: 'connect', expected: 'ok', observed: 'ok', passed: true });
      },
    );
    expect(result).toMatchObject({
      status: 'assertion-failed',
      checks: [{ id: 'connect', passed: true }],
    });
  });

  it('rejects a duplicate passing checkpoint substituted for a mandatory one', async () => {
    const { checks } = await runAccountSwitchScenario();
    const [first, ...remaining] = checks;
    const result = await runWalletScenario(
      'account-switch',
      options,
      async ({ record }) => {
        for (const check of [first, first, ...remaining.slice(1)])
          record(check);
      },
    );
    expect(result.checks).toHaveLength(checks.length);
    expect(result.checks.every(({ passed }) => passed)).toBe(true);
    expect(result.status).toBe('assertion-failed');
  });

  it('runs reset after an unsubscribe error whose message cannot be read', async () => {
    const wallet = createWalletMock(options);
    const unreadable = new Error();
    Object.defineProperty(unreadable, 'message', {
      get() {
        throw new Error('unreadable');
      },
    });
    vi.spyOn(wallet, 'onChange').mockReturnValue(() => {
      throw unreadable;
    });
    const reset = vi.spyOn(wallet, 'reset').mockImplementation(() => {
      throw new Error('reset failed');
    });

    const result = await runWalletScenario(
      'account-switch',
      options,
      async () => {},
      () => wallet,
    );
    expect(reset).toHaveBeenCalledExactlyOnceWith();
    expect(result).toMatchObject({
      status: 'error',
      errors: [
        {
          phase: 'cleanup',
          operation: 'unsubscribe',
          message: 'Unknown exception',
        },
        { phase: 'cleanup', operation: 'reset', message: 'reset failed' },
      ],
    });
  });

  it('unsubscribes and resets after assertion failure while retaining evidence', async () => {
    const wallet = createWalletMock(options);
    const subscribe = wallet.onChange;
    const unsubscribe = vi.fn<() => void>();
    vi.spyOn(wallet, 'onChange').mockImplementation((listener) => {
      unsubscribe.mockImplementation(subscribe(listener));
      return unsubscribe;
    });

    const result = await runWalletScenario(
      'account-switch',
      options,
      async ({ record }) => {
        wallet.connect();
        record({
          id: 'injected',
          expected: false,
          observed: true,
          passed: false,
        });
      },
      () => wallet,
    );

    expect(result).toMatchObject({
      status: 'assertion-failed',
      checks: [{ id: 'injected', passed: false }],
    });
    expect(unsubscribe).toHaveBeenCalledExactlyOnceWith();
    expect(wallet.history).toEqual([]);
    expect(wallet.state).toEqual({
      status: 'disconnected',
      activeAccount: null,
    });
  });

  it('retains the execution and both cleanup errors and attempts both cleanup actions', async () => {
    const wallet = createWalletMock(options);
    const unsubscribe = vi.fn(() => {
      throw new Error('unsubscribe failed');
    });
    vi.spyOn(wallet, 'onChange').mockReturnValue(unsubscribe);
    const reset = vi.spyOn(wallet, 'reset').mockImplementation(() => {
      throw new Error('reset failed');
    });

    const result = await runWalletScenario(
      'account-switch',
      options,
      async ({ record }) => {
        record({
          id: 'before-error',
          expected: true,
          observed: true,
          passed: true,
        });
        throw new Error('execution failed');
      },
      () => wallet,
    );

    expect(result).toMatchObject({
      status: 'error',
      checks: [{ id: 'before-error' }],
      errors: [
        {
          phase: 'execute',
          operation: 'runScenario',
          message: 'execution failed',
        },
        {
          phase: 'cleanup',
          operation: 'unsubscribe',
          message: 'unsubscribe failed',
        },
        { phase: 'cleanup', operation: 'reset', message: 'reset failed' },
      ],
    });
    expect(unsubscribe).toHaveBeenCalledExactlyOnceWith();
    expect(reset).toHaveBeenCalledExactlyOnceWith();
  });

  it('resets the wallet if subscription setup fails', async () => {
    const wallet = createWalletMock(options);
    vi.spyOn(wallet, 'onChange').mockImplementation(() => {
      throw new Error('subscription failed');
    });
    const reset = vi.spyOn(wallet, 'reset');
    const execute = vi.fn(async () => {});

    const result = await runWalletScenario(
      'account-switch',
      options,
      execute,
      () => wallet,
    );

    expect(result).toMatchObject({
      status: 'error',
      checks: [],
      errors: [
        {
          phase: 'setup',
          operation: 'subscribe',
          message: 'subscription failed',
        },
      ],
    });
    expect(execute).not.toHaveBeenCalled();
    expect(reset).toHaveBeenCalledExactlyOnceWith();
  });
});
