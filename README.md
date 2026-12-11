# LevMa Wallet UX Lab

LevMa Wallet UX Lab is an independent, MIT-licensed toolkit for testing Solana wallet interactions and dApp UX reliability. It is intended for dApp developers, wallet integration maintainers, and QA engineers who need reproducible failure cases.

The lab includes offline wallet scenarios for signature rejection and retry, account switching, and wallet disconnection and reconnection. It also exposes a deterministic, in-memory wallet mock for writing additional tests. The npm package is private. See the [roadmap](ROADMAP.md) for future scenarios.

## Install from a local checkout

Use Node.js 24 LTS and npm. Browser and descriptor tests also require Python 3, Linux and libc with `close_range` support, `/proc/self/fd`, and the libseccomp runtime (`libseccomp2` on Debian and Ubuntu).

```sh
npm ci
npx playwright install chromium
```

On Linux, use `npx playwright install --with-deps chromium` if you also need Playwright's browser system libraries. To use an already installed, compatible Chromium for the smoke test, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to its absolute executable path.

## Develop and test

```sh
npm run typecheck
npm run lint
npm run format:check
npm run test:unit
npm run test:offline
npm run test:e2e
npm run build
git diff --check
```

The unit tests cover the original rejection scenario and the wallet mock, including state transitions, signing outcomes, event delivery, history, defensive copying, and replay after reset.

`npm run test:offline` checks descriptor cleanup and verifies that the launcher stops when cleanup fails. `npm run test:e2e` builds locally, then runs Playwright and Chromium under a Linux seccomp filter. The launcher closes and verifies inherited descriptors above stderr and rejects sockets on standard streams. The filter denies IP sockets and outbound connections while allowing the local Unix IPC and pipes used by the runner. It leaves ordinary filesystem and process access available. The browser smoke tests load the compiled scenario and wallet mock through intercepted requests and check for unexpected requests. A separate test checks that a TCP connection is denied.

Install npm dependencies and Chromium before running the browser tests. In CI, the build runs once explicitly and `npm --ignore-scripts run test:e2e` runs the isolated suite against that build. On macOS or Windows, use a Linux environment for the browser and descriptor checks.

Run the included example after building:

```sh
node examples/rejected-signature.mjs
```

The example prints `rejected-signature: rejected` and uses an in-memory wallet fixture.

## Run the wallet scenarios

Import `runSignatureRejectionUxScenario()`, `runAccountSwitchScenario()`, or
`runWalletDisconnectionScenario()` from the package root. Each call creates a
fresh synthetic wallet and returns a wallet-scoped result with expected and
observed evidence for each check. The result status is `passed`,
`assertion-failed`, or `error`. Application recovery and UI behavior require
separate dApp tests.

## Run the offline dApp demos

Message Receipt uses direct DOM handlers to issue an account-scoped receipt.
Session Notebook uses an independent reducer and a confirmation dialog to
record an account-scoped journal entry. The same browser scenarios drive
both user interfaces through rejection and explicit retry, switching
accounts during a pending signature, and disconnecting and reconnecting
during a pending signature.

After installing the project prerequisites, run:

```sh
npm run test:e2e -- dapp-recovery.spec.ts
```

The runner opens the demo pages in isolated Chromium contexts. The pages
discover a synthetic wallet via the official Wallet Standard helpers and
use public, pre-signed Ed25519 fixtures for one fixed message. A dApp
disconnect clears the app session and preserves wallet authorization.
The wallet fixture also supports explicitly withdrawing authorization.

This exercise covers synthetic dApp recovery. It does not validate production
wallet security, general Wallet Standard compliance, arbitrary-message
signing, or blockchain transactions. See [the demo architecture](docs/architecture.md#offline-dapp-fixtures)
and [third-party notices](examples/dapps/THIRD-PARTY-NOTICES.md).

## Use the wallet mock

`createWalletMock({ accounts, signingOutcomes })` creates a disconnected mock. Call `connect()` to select the first synthetic account or pass an account ID. Use `switchAccount(id)` while connected and `disconnect()` to clear the active session.

```ts
import { createWalletMock, SignatureRejectedError } from 'levma-wallet-ux-lab';

const wallet = createWalletMock({
  accounts: [{ id: 'alice' }, { id: 'bob' }],
  signingOutcomes: [
    { kind: 'approve', signature: new Uint8Array(64).fill(7) },
    { kind: 'reject' },
  ],
});

const changes: string[] = [];
const unsubscribe = wallet.onChange((state) => {
  changes.push(state.activeAccount?.id ?? state.status);
});

wallet.connect();
wallet.switchAccount('bob');
const message = new TextEncoder().encode('Synthetic test message');
const signatureFixture = await wallet.signMessage(message);

try {
  await wallet.signMessage(message);
} catch (error) {
  if (!(error instanceof SignatureRejectedError)) throw error;
}

const results = wallet.history.map((call) => call.result);
// changes is ['alice', 'bob'] and results is ['ok', 'ok', 'ok', 'rejected'].
unsubscribe();
wallet.reset();
```

Each connected call with a readable `Uint8Array`, including an empty one, consumes the next available signing outcome. Approval returns a copy of the configured 64-byte fixture. These bytes are synthetic test data and must never be treated as evidence of valid cryptographic signing. Use `MockWalletError.code` to distinguish other failures from user rejection.

`state` and `history` expose immutable snapshots. `onChange` delivers actual state changes synchronously after recording them. `reset()` silently disconnects the mock, clears history and subscriptions, and rewinds the signing sequence. See the [architecture reference](docs/architecture.md#wallet-mock-behavior) for transition, error, and listener details.

The mock exposes an internal test API. The offline demos use a separate bridge for their Wallet Standard feature calls.

See [contributing](CONTRIBUTING.md), [architecture](docs/architecture.md), and the [security policy](SECURITY.md).
