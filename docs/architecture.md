# Architecture

The package emits native ES modules and TypeScript declarations with zero npm runtime dependencies. The public entry point, `src/index.ts`, exposes the wallet mock, the original rejected-signature scenario, and three wallet-level UX scenarios.

| Area             | Role                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/`      | Defines the scenario identifier and asynchronous run contract.                                                                                                |
| `src/wallet/`    | Defines the message signer interface, the rejection error, and the per-instance wallet mock.                                                                  |
| `src/adapters/`  | Supplies an in-memory message signer that always rejects with the expected error.                                                                             |
| `src/scenarios/` | Defines fixed wallet flows and their assertions. The shared lifecycle owns fixture setup, change collection, result reporting, and teardown.                  |
| `tests/unit/`    | Exercises scenario outcomes and the wallet mock, including replay and isolation between instances.                                                            |
| `tests/e2e/`     | Exercises the emitted modules in Chromium. A process-level seccomp filter denies IP networking, and Playwright fulfills page requests with local build files. |
| `examples/`      | Shows how to import and invoke the compiled package in Node.js.                                                                                               |

## Public API

- `rejectedSignatureScenario.id` is `'rejected-signature'` and `run()` resolves to `'rejected'`. The scenario still uses its stateless fixture. The scenario factory also accepts a connected wallet mock through the shared `MessageSigner` interface.
- `createWalletMock(options)` returns a `MockWallet` with `state`, `history`, `connect(accountId?)`, `disconnect()`, `switchAccount(accountId)`, `signMessage(message)`, `onChange(listener)`, and `reset()`.
- The package exports `MockWalletError` and `SignatureRejectedError`, plus `MockWalletAccount`, `MockWalletState`, `MockSignOutcome`, `MockWalletOptions`, `MockWalletErrorCode`, `MockWalletCall`, and `MockWallet` as types.

See the [README example](../README.md#use-the-wallet-mock) for connection, switching, and signing.

## Wallet-level UX scenarios

| Package-root function               | Expected evidence                                                                                                                              |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `runSignatureRejectionUxScenario()` | A typed rejection, one attempt before the explicit retry, and configured fixture bytes on retry.                                               |
| `runAccountSwitchScenario()`        | Two account notifications, stable state on invalid and redundant switches, and signing history attributed to the account active at invocation. |
| `runWalletDisconnectionScenario()`  | Disconnected state and operation failures, followed by default-account reconnect and the next configured signing outcome.                      |

Each run creates a fresh LEV-02 wallet mock, observes state changes, and
records expected and observed data. A run passes only after every required
check passes. Missing checks or observed mismatches yield `assertion-failed`.
Unexpected exceptions yield
`error` with the phase and operation. Teardown attempts both unsubscribe and
reset and preserves checks captured before teardown.

Future dApp tests need to observe pending UI, effects, and the account
requested at the application-provider boundary. Wallet history shows which
account the fixture used, and app-level observations are needed to detect a
stale account request or a stale completion. Wallet Standard authorization
and app session cleanup are separate concerns for LEV-04.

## Wallet mock behavior

The factory requires at least one account. IDs are unique, nonempty strings compared as provided. Labels are optional strings. Creation copies the accounts and signing outcomes, and starts disconnected with an empty history.

| Operation            | Disconnected                                                                                        | Connected                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `connect(id?)`       | Selects the named account or the first fixture account. An unknown ID fails with `UNKNOWN_ACCOUNT`. | Omitting the ID or supplying the current ID is a successful no-op. Any different ID fails with `ALREADY_CONNECTED`.       |
| `switchAccount(id)`  | Fails with `DISCONNECTED`.                                                                          | Selects a known account. Selecting the current account is a successful no-op. An unknown ID fails with `UNKNOWN_ACCOUNT`. |
| `disconnect()`       | Successful no-op.                                                                                   | Clears the active account and preserves the signing cursor.                                                               |
| `signMessage(bytes)` | Rejects with `DISCONNECTED`.                                                                        | Validates and snapshots the bytes, then consumes the next scripted outcome if available.                                  |
| `reset()`            | Restores the creation baseline.                                                                     | Restores the creation baseline.                                                                                           |

### Signing and errors

The default script is empty. Each connected, valid signing request consumes one available outcome in invocation order. `approve` returns a fresh copy of the configured 64-byte `Uint8Array` fixture. `reject` rejects with `SignatureRejectedError`. `fail` rejects with `MockWalletError` and the code `SIGNING_FAILED`. Account selection, consumption, and history recording happen before the call's promise settles. The mock uses no approval timers or queues.

Any readable `Uint8Array` is a valid message, including an empty array and an array from another JavaScript realm. Other typed arrays and unreadable views are invalid. Disconnection takes precedence over message validation. Invalid or disconnected requests leave the signing cursor intact.

| `MockWalletError.code`       | Meaning                                                                                                                |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `INVALID_CONFIG`             | The factory received invalid accounts, outcomes, or approval signature bytes. Each approval requires exactly 64 bytes. |
| `DISCONNECTED`               | Signing or switching was requested while disconnected.                                                                 |
| `UNKNOWN_ACCOUNT`            | The requested ID is absent from the fixture accounts.                                                                  |
| `ALREADY_CONNECTED`          | A connected mock received `connect` with a different ID.                                                               |
| `INVALID_MESSAGE`            | A connected mock received a message that could not be read as a `Uint8Array`.                                          |
| `SIGNING_OUTCOMES_EXHAUSTED` | The signing script has no outcomes left.                                                                               |
| `SIGNING_FAILED`             | The signing script specified a failure.                                                                                |
| `REENTRANT_CALL`             | A command ran during synchronous change delivery.                                                                      |

Configuration and state-control errors throw synchronously. Signing errors reject the promise. Approval signatures are fixture data and must never be used as evidence of valid cryptographic signing.

### Events, history, and reset

`onChange` adds a subscription and returns an idempotent unsubscribe function. Each registration is independent, even when it uses the same callback. The mock commits state and history before delivering actual state changes synchronously in registration order. Adding or removing subscriptions during delivery applies to future events. Callback throws and returned promise rejections are contained without affecting commands or later listeners. The engine does not await listener promises. Any work after an `await` takes place outside synchronous delivery, so use synchronous listeners for deterministic observations. Calling `connect`, `disconnect`, `switchAccount`, `signMessage`, or `reset` during synchronous delivery fails with `REENTRANT_CALL` before recording history.

Each admitted connection, disconnection, switch, or signing call records one entry, including failures and successful no-ops. Entries contain a one-based sequence, the operation, before and after state, and `ok`, `rejected`, or an error code. Entries include an explicitly requested string account ID or readable message bytes when applicable. Invalid messages have no byte snapshot. Snapshots and their nested data are immutable.

`reset()` silently restores the disconnected state, clears subscriptions and history, and rewinds the signing sequence. The next recorded call starts at one. Previously returned snapshots remain valid, and old unsubscribe functions cannot remove later subscriptions. Separate mock instances have separate accounts, state, signing cursors, and subscribers.

### Isolation and Wallet Standard

The engine keeps only synthetic fixtures and call history in memory. It uses no wallet discovery, private keys, funds, cryptographic signing, RPC, transaction broadcasting, persistence, or telemetry. Its state controls, events, and signing methods are internal test APIs. The fixture bridge exposes a limited Wallet Standard surface separately from the package root. See the [roadmap](../ROADMAP.md) for planned scenarios.

## Offline dApp fixtures

The bridge advertises Wallet Standard 1.0.0, `solana:localnet` metadata,
`standard:connect`, `standard:disconnect`, `standard:events`, and
`solana:signMessage`. The app and wallet use the official discovery and
registration helpers. Each browser context hosts one wallet and one app.
The context closure releases the document-level discovery registration.

The wallet exposes one authorized account. Closing the signing session
preserves the authorization and the mock's signing cursor. Wallet-originated
withdrawal clears the grant and publishes an empty account list. Switching
replaces the exposed account and publishes the committed snapshot. The
single-input limit and use of the exact issued account object are fixture
restrictions. The bridge records the requested account before validation and
checks the account and exact fixture message before calling the mock.

The bridge returns public pre-signed Ed25519 vectors produced offline using
disposable synthetic keypairs. Unit tests independently verify both
signatures and the Solana address encoding. Only public keys, addresses,
the fixed message, and signatures are retained. The demo has no runtime
signer, RPC client, or external wallet. The chain identifier is metadata.

Message Receipt uses imperative DOM updates and creates receipts. Session
Notebook has its own reducer and confirmation dialog and records journal
entries. The shared scenarios use two thin UI adapters and a separate wallet
control. A gate holds the next admitted signing response after account and
cursor capture. Releasing it delivers the original outcome to the original
handler, including after an account switch or same-address reconnect. Each
handler reports the outcome it received even when it discards a stale
response. If authorization changes while connecting, the apps use the
current grant when connect settles. A DOM observer records actual protected
effects even if a subsequent render removes them.

The browser harness only serves explicitly allowed local modules and pages.
It blocks service workers, records unexpected requests, and uses the existing
seccomp launcher. Cleanup detaches app and bridge subscriptions, cancels
outstanding signing gates, resets the mock, and closes the browser context.
These fixtures cover synthetic application behavior. Production signing,
transactions, extension interoperability, and full Wallet Standard
compliance require separate evidence.

## Report Schema v1

The two commands share a reporting layer. The wallet command calls the public
wallet scenario functions directly. Playwright attaches safe scenario results
to the six primary dApp tests before their original assertions. A reporter
writes a private per-invocation journal under the offline launcher. It records
the actual test status, an invocation-local ordinal, and the safe attachment.
The runner also keeps Playwright output in that private workspace, separate
from the requested report destination. The outer command reconciles
the report with the execution plan and child outcome. The full-suite command
runs the existing browser tests once, including non-scenario regressions.

| Field           | Contract                                                                                                                                                                                                                   |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion` | Always `1`.                                                                                                                                                                                                                |
| `scope`         | `wallet` or `dapp`.                                                                                                                                                                                                        |
| `status`        | `error` takes precedence over `incomplete`, then `assertion-failed`, then `passed`.                                                                                                                                        |
| `counts`        | `planned`, `passed`, `assertionFailed`, `error`, and `incomplete` count canonical planned rows.                                                                                                                            |
| `scenarios`     | One row per planned scenario and target. Each row has `scenarioId`, `target`, `status`, ordered `checks`, and `errors`. Incomplete rows have a `reason` of `missing`, `duplicate`, `partial`, `skipped`, or `interrupted`. |
| `errors`        | Runner errors are kept separately. Scenario errors retain `phase` and an allowlisted `code` in original order.                                                                                                             |
| `metadata`      | Optional volatile metadata, omitted by default.                                                                                                                                                                            |

Checks retain the ID, pass flag, and projected expected and observed evidence.
The runner verifies flags against the original evidence with the originating
comparison semantics. Publication allows known evidence strings, bounded
numeric data, permitted object fields, and synthetic account labels. Unknown
values use a redaction marker. A redacted value cannot support a passing
assertion. Raw messages, paths, request URLs, environment values, and
Playwright attachments are excluded from the report and report terminal output.

Records follow the planned scenario and target order, with stable check order
and sorted nested fields. Identical results yield identical report bytes
regardless of worker completion order. Unselected cases are outside the plan.
Missing or malformed records never pass. An ordinary failed browser test
returns `1`, including a non-scenario test in the full suite. Infrastructure
or incomplete execution takes precedence and returns `2`. A full-suite
report can have six passing scenario rows and a failed overall result.

The command validates the output destination and acquires a sibling lock
before executing. It atomically places an incomplete report at the destination,
then atomically replaces it with the final result. Existing v1 reports may
be replaced. Other files, symlinks, and already locked destinations are
refused. The writer also refuses a destination or lock replaced during execution. If output preparation fails, the command returns `2` and execution
does not begin. Consumers must check the exit code and use a report from their
current invocation. If the destination cannot be written at all, an existing
file may still be present. After execution starts, an interrupted final write
leaves the incomplete placeholder. Forced termination can leave it and its
lock behind. Remove only that lock after confirming its runner has stopped.
Invalid arguments return `64` without starting execution.

The required GitHub Actions `verify` job uses `--full-suite`. A separate
post-execution step uploads only the current run's
`out/levma/dapp-report-v1.json` as `levma-dapp-report-v1-<run-id>-<attempt>`
for seven days. The report marker is emitted outside the offline child
after execution and a check that the destination still contains the report
written by that invocation. The upload is attempted after a browser
failure if this marker exists and the job is not cancelled. A successful
upload cannot override a failed browser step. Journals and raw test output
are excluded from the artifact.
