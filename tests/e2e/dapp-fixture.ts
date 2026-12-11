import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from '@playwright/test';
import type {
  DemoId,
  DemoRun,
  DiscoveryOrder,
} from '../../src/internal/demo-dapps/bootstrap.js';
import type {
  FixtureOptions,
  SyntheticWalletFixture,
} from '../../src/internal/wallet-standard/bridge.js';

const origin = 'https://dapps.wallet-lab.test';
const entry = '/dist/internal/demo-dapps/bootstrap.js';
const timeout = 4000;

const modules = [
  '/dist/internal/demo-dapps/bootstrap.js',
  '/dist/internal/demo-dapps/message-receipt.js',
  '/dist/internal/demo-dapps/session-notebook.js',
  '/dist/internal/wallet-standard/bridge.js',
  '/dist/internal/wallet-standard/fixtures.js',
  '/dist/wallet/mock-wallet.js',
  '/dist/wallet/message-signer.js',
  '/node_modules/@wallet-standard/app/lib/esm/index.js',
  '/node_modules/@wallet-standard/app/lib/esm/wallets.js',
  '/node_modules/@wallet-standard/wallet/lib/esm/index.js',
  '/node_modules/@wallet-standard/wallet/lib/esm/register.js',
  '/node_modules/@wallet-standard/wallet/lib/esm/util.js',
];
const importMap = JSON.stringify({
  imports: {
    '@wallet-standard/app':
      '/node_modules/@wallet-standard/app/lib/esm/index.js',
    '@wallet-standard/wallet':
      '/node_modules/@wallet-standard/wallet/lib/esm/index.js',
  },
});

async function withinTeardownDeadline<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('Fixture teardown did not settle')),
        timeout,
      );
    });
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

type UiError = 'user-rejected' | 'disconnected' | 'wallet-error';
type Connection = 'disconnected' | 'connecting' | 'connected';

interface Effect {
  readonly attempt: number;
  readonly address: string;
}

export interface DappObservation {
  readonly connection: Connection;
  readonly activeAddress: string | null;
  readonly accountScopeAddress: string | null;
  readonly signEnabled: boolean;
  readonly pendingSign: boolean;
  readonly error: UiError | null;
  readonly completions: readonly Effect[];
}

export interface DappAdapter {
  mount(): Promise<void>;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  sign(): Promise<number>;
  observe(): Promise<DappObservation>;
  waitForConnection(connection: Connection): Promise<void>;
  waitForSettlement(attempt: number): Promise<string | null>;
  dispose(): Promise<void>;
}

type Evidence = ReturnType<SyntheticWalletFixture['inspect']>;
type HeldSign = Awaited<
  ReturnType<
    ReturnType<SyntheticWalletFixture['holdNextSign']>['waitForAdmission']
  >
>;

interface BrowserState {
  readonly run: DemoRun;
  readonly held: Map<number, HeldSign>;
  readonly collectEffects: () => readonly Effect[];
  readonly stopObserving: () => void;
}

declare global {
  interface Window {
    levmaDemo?: BrowserState;
  }
}

export async function createDappFixture(
  browser: Browser,
  demo: DemoId,
  order: DiscoveryOrder,
  options: FixtureOptions,
) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const unexpectedRequests: string[] = [];
  const pageErrors: string[] = [];
  const htmlPath = `/examples/dapps/${demo}.html`;
  let page: Page;
  try {
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (
        url.origin === origin &&
        !url.search &&
        route.request().method() === 'GET'
      ) {
        if (url.pathname === htmlPath) {
          const html = await readFile(
            new URL('../..' + htmlPath, import.meta.url),
            'utf8',
          );
          await route.fulfill({
            contentType: 'text/html',
            body: html.replace(
              '</head>',
              `<script type="importmap">${importMap}</script></head>`,
            ),
          });
          return;
        }
        if (modules.includes(url.pathname)) {
          const path = fileURLToPath(
            new URL('../..' + url.pathname, import.meta.url),
          );
          await route.fulfill({ contentType: 'text/javascript', path });
          return;
        }
      }
      unexpectedRequests.push(url.href);
      await route.abort();
    });
    page = await context.newPage();
    page.on('pageerror', (error) => {
      pageErrors.push(error.message);
    });
  } catch (error) {
    await context.close();
    throw error;
  }

  const ui = (name: string) => page.locator(`[data-ui="${name}"]`);
  async function click(name: string) {
    await ui(name).click({ timeout });
  }

  const app: DappAdapter = {
    async mount() {
      await page.goto(origin + htmlPath, { timeout });
      await page.evaluate(
        async ({ demo, order, options, entry }) => {
          const {
            startDemo,
          }: typeof import('../../src/internal/demo-dapps/bootstrap.js') =
            await import(entry);
          const effects: Effect[] = [];
          function capture(records: readonly MutationRecord[]) {
            for (const record of records) {
              for (const node of record.addedNodes) {
                if (
                  node instanceof HTMLElement &&
                  node.matches('li[data-attempt][data-address]')
                ) {
                  effects.push({
                    attempt: Number(node.dataset.attempt),
                    address: node.dataset.address!,
                  });
                }
              }
            }
          }
          const observer = new MutationObserver(capture);
          observer.observe(document.querySelector('[data-ui=effects]')!, {
            childList: true,
          });
          try {
            window.levmaDemo = {
              run: await startDemo(demo, order, options),
              held: new Map(),
              collectEffects() {
                capture(observer.takeRecords());
                return effects.slice();
              },
              stopObserving() {
                observer.disconnect();
              },
            };
          } catch (error) {
            observer.disconnect();
            throw error;
          }
        },
        { demo, order, options, entry },
      );
    },
    async connect() {
      if (
        demo === 'session-notebook' &&
        (await ui('wallets').inputValue()) === ''
      ) {
        await ui('wallets').selectOption(
          { label: 'LevMa Synthetic Wallet' },
          { timeout },
        );
      }
      await click('connect');
    },
    async disconnect() {
      await click('disconnect');
    },
    async sign() {
      await click('sign');
      if (demo === 'session-notebook') await click('confirm');
      return Number(await page.locator('main').getAttribute('data-attempt'));
    },
    observe() {
      return page.evaluate(() => {
        const ui = (name: string) =>
          document.querySelector<HTMLElement>(`[data-ui="${name}"]`)!;
        const root = document.querySelector('main')!;
        return {
          connection: root.dataset.connection as Connection,
          activeAddress: (ui('active') as HTMLOutputElement).value || null,
          accountScopeAddress: ui('account-scope').dataset.address || null,
          signEnabled: !(ui('sign') as HTMLButtonElement).disabled,
          pendingSign: root.dataset.pending === 'true',
          error: (ui('error').dataset.code || null) as UiError | null,
          completions: window.levmaDemo!.collectEffects(),
        };
      });
    },
    async waitForConnection(connection) {
      await page
        .locator(`main[data-connection="${connection}"]`)
        .waitFor({ state: 'attached', timeout });
    },
    async dispose() {
      await page.evaluate(() => window.levmaDemo?.run.disposeApp());
    },
    async waitForSettlement(attempt) {
      return page
        .locator(`[data-settled="${attempt}"]`)
        .getAttribute('data-outcome', { timeout });
    },
  };

  let reservationId = 0;
  return {
    app,
    async holdNextSign() {
      const id = ++reservationId;
      await page.evaluate((id) => {
        const fixture = window.levmaDemo!;
        void fixture.run.fixture
          .holdNextSign()
          .waitForAdmission()
          .then(
            (held) => {
              fixture.held.set(id, held);
            },
            () => {
              /* Disposed before admission. */
            },
          );
      }, id);
      return {
        async waitForAdmission() {
          await page.waitForFunction(
            (id) => window.levmaDemo!.held.has(id),
            id,
            { timeout },
          );
          const callId = await page.evaluate(
            (id) => window.levmaDemo!.held.get(id)!.callId,
            id,
          );
          return {
            callId,
            async release() {
              await page.evaluate((id) => {
                const state = window.levmaDemo!;
                state.held.get(id)!.release();
                state.held.delete(id);
              }, id);
            },
          };
        },
      };
    },
    switchAccount(id: string) {
      return page.evaluate(
        (id) => window.levmaDemo!.run.fixture.switchAccount(id),
        id,
      );
    },
    withdrawOnNextGrant() {
      return page.evaluate(() => {
        const fixture = window.levmaDemo!.run.fixture;
        const off = fixture.wallet.features['standard:events'].on(
          'change',
          ({ accounts }) => {
            if (!accounts?.length) return;
            off();
            queueMicrotask(() => fixture.withdrawAuthorization());
          },
        );
      });
    },
    withdrawAuthorization() {
      return page.evaluate(() =>
        window.levmaDemo!.run.fixture.withdrawAuthorization(),
      );
    },
    inspect(): Promise<Evidence> {
      return page.evaluate(() => window.levmaDemo!.run.fixture.inspect());
    },
    async dispose() {
      const errors: string[] = [];
      let evidence: Evidence | null = null;
      let completions: readonly Effect[] = [];
      try {
        try {
          await app.dispose();
        } catch (error) {
          errors.push(error instanceof Error ? error.message : String(error));
        }
        const final = await withinTeardownDeadline(
          page.evaluate(async () => {
            const state = window.levmaDemo;
            if (!state) return null;
            let error: string | null = null;
            try {
              await state.run.fixture.dispose();
            } catch (failure) {
              error =
                failure instanceof Error ? failure.message : String(failure);
            } finally {
              state.held.clear();
            }
            try {
              return {
                evidence: state.run.fixture.inspect(),
                completions: state.collectEffects(),
                error,
              };
            } finally {
              state.stopObserving();
            }
          }),
        );
        if (final) {
          evidence = final.evidence;
          completions = final.completions;
          if (final.error) errors.push(final.error);
        }
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      } finally {
        try {
          await context.close();
        } catch (error) {
          errors.push(error instanceof Error ? error.message : String(error));
        }
      }
      return {
        evidence,
        completions,
        errors,
        unexpectedRequests: unexpectedRequests.slice(),
        pageErrors: pageErrors.slice(),
      };
    },
  };
}

export type DappFixture = Awaited<ReturnType<typeof createDappFixture>>;
