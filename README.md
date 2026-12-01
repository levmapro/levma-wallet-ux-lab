# LevMa Wallet UX Lab

LevMa Wallet UX Lab is an independent, MIT-licensed toolkit for testing Solana wallet interactions and dApp UX reliability. It is intended for dApp developers, wallet integration maintainers, and QA engineers who need reproducible failure cases.

The v0.1.0 development foundation includes one offline scenario that simulates a wallet declining a message signature request. The npm package is private. Wallet connection failures, network errors, session interruptions, real wallet integration, and a general simulation engine are planned or outside the current scope. See the [roadmap](ROADMAP.md) for details.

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

The unit tests exercise the wired signer through the public entry point and check the exact message bytes, the expected rejection, an unexpected error, and an unexpected successful signature.

`npm run test:offline` checks descriptor cleanup and verifies that the launcher stops when cleanup fails. `npm run test:e2e` builds locally, then runs Playwright and Chromium under a Linux seccomp filter. The launcher closes and verifies inherited descriptors above stderr and rejects sockets on standard streams. The filter denies IP sockets and outbound connections while allowing the local Unix IPC and pipes used by the runner. It leaves ordinary filesystem and process access available. The browser smoke test loads compiled ES modules through intercepted requests, and a separate test checks that a TCP connection is denied.

Install npm dependencies and Chromium before running the browser tests. In CI, the build runs once explicitly and `npm --ignore-scripts run test:e2e` runs the isolated suite against that build. On macOS or Windows, use a Linux environment for the browser and descriptor checks.

Run the included example after building:

```sh
node examples/rejected-signature.mjs
```

The example prints `rejected-signature: rejected` and uses an in-memory wallet fixture.

See [contributing](CONTRIBUTING.md), [architecture](docs/architecture.md), and the [security policy](SECURITY.md).
