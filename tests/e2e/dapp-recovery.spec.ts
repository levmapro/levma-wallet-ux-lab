import { signingFixture } from '../../src/internal/wallet-standard/fixtures.js';
import {
  dappRequiredChecks,
  projectResult,
  scenarioAttachment,
  scenarioTag,
  targetTag,
} from '../../src/internal/scenario-reporting.js';
import { expect, test } from '@playwright/test';
import { createDappFixture } from './dapp-fixture.js';
import {
  accountSwitchRecovery,
  disconnectionRecovery,
  signatureRecovery,
} from './dapp-scenarios.js';

const demos = [
  ['message-receipt', 'wallet-first'],
  ['session-notebook', 'app-first'],
] as const;
const flows = [
  ['signature recovery', 'signature-rejection-ux', signatureRecovery],
  ['account switching', 'account-switch', accountSwitchRecovery],
  ['disconnection recovery', 'wallet-disconnection', disconnectionRecovery],
] as const;

for (const [demo, order] of demos) {
  for (const [flow, scenarioId, run] of flows) {
    test(
      `shared dApp: ${demo} — ${flow}`,
      {
        tag: ['@levma-recovery', scenarioTag(scenarioId), targetTag(demo)],
      },
      async ({ browser }, testInfo) => {
        const result = await run({ browser, demo, order });
        if (process.env.LEVMA_REPORT_JOURNAL) {
          const addresses = new Map(
            (['alice', 'bob'] as const).map((id) => [
              signingFixture(id).address,
              id,
            ]),
          );
          const row = projectResult(
            { scenarioId, target: demo },
            result,
            dappRequiredChecks(scenarioId),
            addresses,
          );
          await testInfo.attach(scenarioAttachment, {
            body: JSON.stringify(row),
            contentType: 'application/json',
          });
        }
        expect(result.status, JSON.stringify(result, null, 2)).toBe('passed');
      },
    );
  }
}

for (const [demo, order] of demos) {
  for (const [flow, run] of [
    ['account switch', accountSwitchRecovery],
    ['same-address reconnect', disconnectionRecovery],
  ] as const) {
    test(`${demo} handles a stale rejection after ${flow}`, async ({
      browser,
    }) => {
      const result = await run({ browser, demo, order }, 'rejected');
      expect(result.status, JSON.stringify(result, null, 2)).toBe('passed');
    });
  }
}

test('discovery and teardown isolate two parallel apps and a subsequent clean context', async ({
  browser,
}) => {
  const receipt = await createDappFixture(
    browser,
    'message-receipt',
    'app-first',
    { outcomes: ['alice'] },
  );
  const fixtures = [receipt];
  try {
    const notebook = await createDappFixture(
      browser,
      'session-notebook',
      'wallet-first',
      {
        initialAccount: 'bob',
        outcomes: ['bob'],
      },
    );
    fixtures.push(notebook);
    await Promise.all(fixtures.map(({ app }) => app.mount()));
    await Promise.all(fixtures.map(({ app }) => app.connect()));
    await Promise.all(
      fixtures.map(({ app }) => app.waitForConnection('connected')),
    );
    const [alice, bob] = await Promise.all(
      fixtures.map((fixture) => fixture.inspect()),
    );
    expect([alice.authorized, bob.authorized]).toEqual(['alice', 'bob']);
    const hold = await receipt.holdNextSign();
    await receipt.app.sign();
    await hold.waitForAdmission();
    expect((await notebook.inspect()).calls).toEqual([]);
  } finally {
    for (const result of await Promise.all(
      fixtures.map((fixture) => fixture.dispose()),
    )) {
      expect(result.errors).toEqual([]);
      expect(result.unexpectedRequests).toEqual([]);
      expect(result.pageErrors).toEqual([]);
      expect(result.evidence).toMatchObject({
        disposed: true,
        heldCount: 0,
        listenerCount: 0,
        history: [],
      });
      expect(
        result.evidence?.calls.every((call) => call.delivery === 'cancelled'),
      ).toBe(true);
      expect(result.completions).toEqual([]);
    }
  }
  const next = await createDappFixture(
    browser,
    'message-receipt',
    'wallet-first',
    { outcomes: [] },
  );
  try {
    await next.app.mount();
    expect(await next.inspect()).toMatchObject({
      authorized: null,
      calls: [],
      notifications: [],
    });
    expect(await next.app.observe()).toMatchObject({
      connection: 'disconnected',
      signEnabled: false,
      completions: [],
    });
  } finally {
    const final = await next.dispose();
    expect(final.errors).toEqual([]);
    expect(final.unexpectedRequests).toEqual([]);
    expect(final.pageErrors).toEqual([]);
  }
});

for (const [demo, order] of demos) {
  test(`${demo} honors authorization withdrawn before connect settles`, async ({
    browser,
  }) => {
    const fixture = await createDappFixture(browser, demo, order, {
      outcomes: [],
    });
    try {
      await fixture.app.mount();
      await fixture.withdrawOnNextGrant();
      await fixture.app.connect();
      const evidence = await fixture.inspect();
      expect(evidence).toMatchObject({
        authorized: null,
        sessionAccount: null,
        calls: [],
      });
      expect(evidence.notifications.map((accounts) => accounts.length)).toEqual(
        [1, 0],
      );
      expect(await fixture.app.observe()).toMatchObject({
        connection: 'disconnected',
        activeAddress: null,
        accountScopeAddress: null,
        signEnabled: false,
      });

      await fixture.app.connect();
      await fixture.app.waitForConnection('connected');
      expect(await fixture.app.observe()).toMatchObject({ signEnabled: true });
    } finally {
      const result = await fixture.dispose();
      expect(result.errors).toEqual([]);
      expect(result.unexpectedRequests).toEqual([]);
      expect(result.pageErrors).toEqual([]);
    }
  });
}
