import { createConnection } from 'node:net';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const origin = 'https://wallet-lab.test';
const entry = '/dist/index.js';

test('runs the compiled signature rejection scenario in Chromium', async ({
  page,
}) => {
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
