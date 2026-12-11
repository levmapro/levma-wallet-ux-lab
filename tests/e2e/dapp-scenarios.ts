import { isDeepStrictEqual } from 'node:util';
import { errors as playwrightErrors, type Browser } from '@playwright/test';
import type {
  DemoId,
  DiscoveryOrder,
} from '../../src/internal/demo-dapps/bootstrap.js';
import { signingFixture } from '../../src/internal/wallet-standard/fixtures.js';
import type { FixtureOptions } from '../../src/internal/wallet-standard/bridge.js';
import type {
  CoreUxScenarioId,
  ScenarioCheck,
  ScenarioRunError,
} from '../../src/index.js';
import {
  createDappFixture,
  type DappFixture,
  type DappObservation,
} from './dapp-fixture.js';

type Observation = ScenarioCheck['observed'];
type Check = (id: string, expected: Observation, observed: Observation) => void;

type DappScenarioResult = {
  readonly id: CoreUxScenarioId;
  readonly demo: DemoId;
  readonly scope: 'dapp';
  readonly checks: readonly ScenarioCheck[];
} & (
  | { readonly status: 'passed' | 'assertion-failed' }
  | { readonly status: 'error'; readonly errors: readonly ScenarioRunError[] }
);

interface Target {
  readonly browser: Browser;
  readonly demo: DemoId;
  readonly order: DiscoveryOrder;
}

const alice = signingFixture('alice').address;
const bob = signingFixture('bob').address;
const message = Array.from(signingFixture('alice').message);
const connected = (address: string, pending = false) => [
  'connected',
  address,
  address,
  pending,
  !pending,
];
const disconnected = ['disconnected', null, null, false, false];

function ui(state: DappObservation) {
  return [
    state.connection,
    state.activeAddress,
    state.accountScopeAddress,
    state.pendingSign,
    state.signEnabled,
  ];
}

function effects(state: DappObservation) {
  return state.completions.map(({ attempt, address }) => [attempt, address]);
}

async function startSign(fixture: DappFixture) {
  const reservation = await fixture.holdNextSign();
  const attempt = await fixture.app.sign();
  const held = await reservation.waitForAdmission();
  return { attempt, ...held };
}

async function observeDelivery(
  fixture: DappFixture,
  { attempt, callId }: Awaited<ReturnType<typeof startSign>>,
) {
  const received = await fixture.app.waitForSettlement(attempt);
  const call = (await fixture.inspect()).calls.find(({ id }) => id === callId);
  return [call?.outcome ?? null, call?.delivery ?? null, received];
}

type StaleOutcome = 'approved' | 'rejected';

async function run(
  target: Target,
  id: CoreUxScenarioId,
  options: FixtureOptions,
  checkpoints: readonly string[],
  expectedEffect: readonly [number, string],
  execute: (fixture: DappFixture, check: Check) => Promise<void>,
): Promise<DappScenarioResult> {
  const checks: ScenarioCheck[] = [];
  const errors: ScenarioRunError[] = [];
  const check: Check = (id, expected, observed) => {
    checks.push({
      id,
      expected,
      observed,
      passed: isDeepStrictEqual(expected, observed),
    });
  };
  let fixture: DappFixture | undefined;
  let operation = 'mount';
  try {
    fixture = await createDappFixture(
      target.browser,
      target.demo,
      target.order,
      options,
    );
    await fixture.app.mount();
    operation = 'scenario';
    await execute(fixture, check);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof playwrightErrors.TimeoutError) {
      check(
        checkpoints[checks.length] ?? 'completion',
        'observable checkpoint',
        message,
      );
    } else {
      errors.push({
        phase: operation === 'mount' ? 'setup' : 'execute',
        operation,
        message,
      });
    }
  } finally {
    if (fixture) {
      try {
        const final = await fixture.dispose();
        for (const message of final.errors)
          errors.push({ phase: 'cleanup', operation: 'dispose', message });
        check(
          'offline',
          [[], []],
          [final.unexpectedRequests, final.pageErrors],
        );
        const evidence = final.evidence;
        check(
          'teardown',
          [true, 0, false, 0, 0, null],
          evidence
            ? [
                evidence.disposed,
                evidence.heldCount,
                evidence.reserved,
                evidence.listenerCount,
                evidence.history.length,
                evidence.sessionAccount,
              ]
            : null,
        );
        check('final-provider-count', 2, evidence?.calls.length ?? null);
        check(
          'final-effects',
          [expectedEffect],
          final.completions.map(({ attempt, address }) => [attempt, address]),
        );
      } catch (error) {
        errors.push({
          phase: 'cleanup',
          operation: 'dispose',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  const result = { id, demo: target.demo, scope: 'dapp' as const, checks };
  if (errors.length) return { ...result, status: 'error', errors };
  const required = [
    ...checkpoints,
    'offline',
    'teardown',
    'final-provider-count',
    'final-effects',
  ];
  const passed =
    checks.length === required.length &&
    checks.every(
      (check, index) => check.id === required[index] && check.passed,
    );
  return { ...result, status: passed ? 'passed' : 'assertion-failed' };
}

export function signatureRecovery(target: Target) {
  return run(
    target,
    'signature-rejection-ux',
    { outcomes: ['reject', 'alice'] },
    [
      'connected',
      'pending',
      'first-delivery',
      'rejection-ui',
      'no-auto-retry',
      'no-rejected-effect',
      'retry-pending',
      'retry-delivery',
      'retry-provider',
      'retry-ui',
      'one-retry-effect',
    ],
    [2, alice],
    async (fixture, check) => {
      const { app } = fixture;
      await app.connect();
      await app.waitForConnection('connected');
      check('connected', connected(alice), ui(await app.observe()));
      const first = await startSign(fixture);
      check('pending', connected(alice, true), ui(await app.observe()));
      await first.release();
      check(
        'first-delivery',
        ['rejected', 'delivered', 'rejected'],
        await observeDelivery(fixture, first),
      );
      const rejected = await app.observe();
      check(
        'rejection-ui',
        [...connected(alice), 'user-rejected'],
        [...ui(rejected), rejected.error],
      );
      check(
        'no-auto-retry',
        [[1, alice, 'alice', message, 'rejected']],
        (await fixture.inspect()).calls.map((call) => [
          call.id,
          call.requestedAddress,
          call.admittedAccount,
          call.message,
          call.outcome,
        ]),
      );
      check('no-rejected-effect', [], effects(rejected));

      const retry = await startSign(fixture);
      check('retry-pending', connected(alice, true), ui(await app.observe()));
      await retry.release();
      check(
        'retry-delivery',
        ['approved', 'delivered', 'approved'],
        await observeDelivery(fixture, retry),
      );
      const recovered = await app.observe();
      check(
        'retry-provider',
        [2, alice, 'alice', message, 'approved'],
        (await fixture.inspect()).calls
          .slice(1)
          .map((call) => [
            call.id,
            call.requestedAddress,
            call.admittedAccount,
            call.message,
            call.outcome,
          ])[0] ?? null,
      );
      check(
        'retry-ui',
        [...connected(alice), null],
        [...ui(recovered), recovered.error],
      );
      check('one-retry-effect', [[2, alice]], effects(recovered));
    },
  );
}

export function accountSwitchRecovery(
  target: Target,
  staleOutcome: StaleOutcome = 'approved',
) {
  return run(
    target,
    'account-switch',
    { outcomes: [staleOutcome === 'approved' ? 'alice' : 'reject', 'bob'] },
    [
      'alice-pending',
      'switch',
      'bob-active',
      'negative-switches',
      'notification-order',
      'bob-unchanged',
      'bob-pending',
      'requested-accounts',
      'stale-account-delivery',
      'stale-account-response',
      'no-stale-account-effect',
      'bob-settled',
      'one-bob-effect',
    ],
    [2, bob],
    async (fixture, check) => {
      const { app } = fixture;
      await app.connect();
      await app.waitForConnection('connected');
      const before = await startSign(fixture);
      check('alice-pending', connected(alice, true), ui(await app.observe()));
      check('switch', 'switched', await fixture.switchAccount('bob'));
      check('bob-active', connected(bob), ui(await app.observe()));
      check(
        'negative-switches',
        ['unknown-account', 'unchanged'],
        [
          await fixture.switchAccount('absent'),
          await fixture.switchAccount('bob'),
        ],
      );
      check(
        'notification-order',
        [[alice], [bob]],
        (await fixture.inspect()).notifications,
      );
      check('bob-unchanged', connected(bob), ui(await app.observe()));

      const after = await startSign(fixture);
      check('bob-pending', connected(bob, true), ui(await app.observe()));
      check(
        'requested-accounts',
        [
          [before.callId, alice, 'alice', message],
          [after.callId, bob, 'bob', message],
        ],
        (await fixture.inspect()).calls.map((call) => [
          call.id,
          call.requestedAddress,
          call.admittedAccount,
          call.message,
        ]),
      );
      await before.release();
      check(
        'stale-account-delivery',
        [staleOutcome, 'delivered', staleOutcome],
        await observeDelivery(fixture, before),
      );
      const stale = await app.observe();
      check(
        'stale-account-response',
        [...connected(bob, true), null],
        [...ui(stale), stale.error],
      );
      check('no-stale-account-effect', [], effects(stale));
      await after.release();
      await app.waitForSettlement(after.attempt);
      const settled = await app.observe();
      check(
        'bob-settled',
        [...connected(bob), null],
        [...ui(settled), settled.error],
      );
      check('one-bob-effect', [[2, bob]], effects(settled));
    },
  );
}

export function disconnectionRecovery(
  target: Target,
  staleOutcome: StaleOutcome = 'approved',
) {
  return run(
    target,
    'wallet-disconnection',
    { outcomes: [staleOutcome === 'approved' ? 'alice' : 'reject', 'alice'] },
    [
      'old-session-pending',
      'disconnected-controls',
      'retained-authorization',
      'same-address-reconnect',
      'current-session-pending',
      'session-signing',
      'stale-session-delivery',
      'stale-session-response',
      'no-stale-session-effect',
      'current-session-settled',
      'one-current-effect',
      'withdrawal-ui',
      'withdrawal-event',
    ],
    [2, alice],
    async (fixture, check) => {
      const { app } = fixture;
      await app.connect();
      await app.waitForConnection('connected');
      const before = await startSign(fixture);
      check(
        'old-session-pending',
        connected(alice, true),
        ui(await app.observe()),
      );
      await app.disconnect();
      await app.waitForConnection('disconnected');
      check('disconnected-controls', disconnected, ui(await app.observe()));
      const closed = await fixture.inspect();
      check(
        'retained-authorization',
        ['alice', null, [[alice]], 1],
        [
          closed.authorized,
          closed.sessionAccount,
          closed.notifications,
          closed.calls.length,
        ],
      );

      await app.connect();
      await app.waitForConnection('connected');
      check(
        'same-address-reconnect',
        connected(alice),
        ui(await app.observe()),
      );
      const after = await startSign(fixture);
      check(
        'current-session-pending',
        connected(alice, true),
        ui(await app.observe()),
      );
      check(
        'session-signing',
        [
          [before.callId, alice, 2],
          [after.callId, alice, 5],
        ],
        (await fixture.inspect()).calls.map((call) => [
          call.id,
          call.requestedAddress,
          call.mockSequence,
        ]),
      );
      await before.release();
      check(
        'stale-session-delivery',
        [staleOutcome, 'delivered', staleOutcome],
        await observeDelivery(fixture, before),
      );
      const stale = await app.observe();
      check(
        'stale-session-response',
        [...connected(alice, true), null],
        [...ui(stale), stale.error],
      );
      check('no-stale-session-effect', [], effects(stale));
      await after.release();
      await app.waitForSettlement(after.attempt);
      const current = await app.observe();
      check(
        'current-session-settled',
        [...connected(alice), null],
        [...ui(current), current.error],
      );
      check('one-current-effect', [[2, alice]], effects(current));

      await fixture.withdrawAuthorization();
      await app.waitForConnection('disconnected');
      check('withdrawal-ui', disconnected, ui(await app.observe()));
      const withdrawn = await fixture.inspect();
      check(
        'withdrawal-event',
        [null, null, [[alice], []]],
        [
          withdrawn.authorized,
          withdrawn.sessionAccount,
          withdrawn.notifications,
        ],
      );
    },
  );
}
