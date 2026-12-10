import { createConnection } from 'node:net';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const origin = 'https://wallet-lab.test';
const entry = '/dist/index.js';

async function serveBuild(page: Page): Promise<string[]> {
  const unexpectedRequests: string[] = [];

  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());

    if (url.origin === origin && url.pathname === '/') {
      await route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html>',
      });
      return;
    }

    if (
      url.origin === origin &&
      /^\/dist\/(?:[a-z-]+\/)*[a-z-]+\.js$/.test(url.pathname)
    ) {
      const file = new URL(`../..${url.pathname}`, import.meta.url);
      await route.fulfill({
        contentType: 'text/javascript',
        path: fileURLToPath(file),
      });
      return;
    }

    unexpectedRequests.push(url.href);
    await route.abort();
  });

  await page.goto(origin);
  return unexpectedRequests;
}

test('runs the compiled signature rejection scenario in Chromium', async ({
  page,
}) => {
  const unexpectedRequests = await serveBuild(page);
  const result = await page.evaluate(async (moduleUrl) => {
    const { rejectedSignatureScenario } = await import(moduleUrl);
    return {
      id: rejectedSignatureScenario.id,
      outcome: await rejectedSignatureScenario.run(),
    };
  }, entry);

  expect(result).toEqual({ id: 'rejected-signature', outcome: 'rejected' });
  expect(unexpectedRequests).toEqual([]);
});

test('runs the compiled wallet mock through signing and reset in Chromium', async ({
  page,
}) => {
  const unexpectedRequests = await serveBuild(page);
  const result = await page.evaluate(async (moduleUrl) => {
    const {
      createWalletMock,
      SignatureRejectedError,
    }: typeof import('../../src/index.js') = await import(moduleUrl);
    const wallet = createWalletMock({
      accounts: [{ id: 'alice' }, { id: 'bob' }],
      signingOutcomes: [
        { kind: 'approve', signature: new Uint8Array(64).fill(7) },
        { kind: 'reject' },
      ],
    });
    const observed: string[] = [];
    wallet.onChange((state) => {
      observed.push(state.activeAccount?.id ?? state.status);
    });
    wallet.connect();
    wallet.switchAccount('bob');
    const message = new Uint8Array([5, 9]);
    const signature = await wallet.signMessage(message);
    let rejected = false;
    try {
      await wallet.signMessage(message);
    } catch (error) {
      if (!(error instanceof SignatureRejectedError)) throw error;
      rejected = true;
    }

    const history = wallet.history.map(
      ({ sequence, operation, after, message, result }) => [
        sequence,
        operation,
        after.activeAccount?.id,
        message ?? null,
        result,
      ],
    );
    wallet.reset();
    const reset = { state: wallet.state, history: wallet.history };
    wallet.connect();
    const replayed = await wallet.signMessage(message);

    return {
      signature: Array.from(signature),
      rejected,
      history,
      observed,
      reset,
      replayed: Array.from(replayed),
      replaySequence: wallet.history[0].sequence,
    };
  }, entry);

  expect(result).toEqual({
    signature: Array<number>(64).fill(7),
    rejected: true,
    history: [
      [1, 'connect', 'alice', null, 'ok'],
      [2, 'switchAccount', 'bob', null, 'ok'],
      [3, 'signMessage', 'bob', [5, 9], 'ok'],
      [4, 'signMessage', 'bob', [5, 9], 'rejected'],
    ],
    observed: ['alice', 'bob'],
    reset: {
      state: { status: 'disconnected', activeAccount: null },
      history: [],
    },
    replayed: Array<number>(64).fill(7),
    replaySequence: 1,
  });
  expect(unexpectedRequests).toEqual([]);
});

test('denies TCP connections from the test process', async () => {
  const connection = createConnection({ host: '127.0.0.1', port: 9 });
  try {
    await expect(
      new Promise<void>((resolve, reject) => {
        connection.once('connect', resolve);
        connection.once('error', reject);
      }),
    ).rejects.toMatchObject({ code: 'EPERM' });
  } finally {
    connection.destroy();
  }
});

for (const [exportName, id, checkId, observed] of [
  [
    'runSignatureRejectionUxScenario',
    'signature-rejection-ux',
    'first-signing-result',
    ['rejected', null],
  ],
  [
    'runAccountSwitchScenario',
    'account-switch',
    'changes',
    [
      ['connected', 'alice'],
      ['connected', 'bob'],
    ],
  ],
  [
    'runWalletDisconnectionScenario',
    'wallet-disconnection',
    'disconnected-signing-result',
    ['DISCONNECTED', null],
  ],
] as const) {
  test(`runs the compiled ${id} scenario in Chromium`, async ({ page }) => {
    const unexpectedRequests = await serveBuild(page);
    const result = await page.evaluate(
      async ({ moduleUrl, exportName }) => {
        const scenarios: typeof import('../../src/index.js') = await import(
          moduleUrl
        );
        return scenarios[exportName]();
      },
      { moduleUrl: entry, exportName },
    );

    expect(result).toMatchObject({ id, scope: 'wallet', status: 'passed' });
    expect(result.checks).toContainEqual({
      id: checkId,
      expected: observed,
      observed,
      passed: true,
    });
    expect(unexpectedRequests).toEqual([]);
  });
}
