# Roadmap

## v0.1.0 foundation

- Establish the strict TypeScript build and verification workflow.
- Provide a deterministic message signature rejection fixture and verify it in Node.js and Chromium.

## Core wallet scenarios

- Verify signature rejection and explicit retry, account switching, and wallet disconnection and reconnection.
- Report deterministic wallet observations and results in Node.js and Chromium.

## dApp recovery milestone

- LEV-04 uses a synthetic Wallet Standard fixture and two independent offline demo dApps to exercise the shared recovery scenarios.
- Focused review, hosted CI, and protected merge are required for milestone acceptance.

## Scenario reporting milestone

- LEV-05 adds built-in wallet and dApp commands, Report Schema v1, and an isolated browser CI report.
- Focused review, hosted CI and artifact verification, and protected merge are required for milestone acceptance.

## Future work

- Add deterministic scenarios for wallet connection failure, network errors, and interrupted sessions.

The npm package remains private pending explicit publication approval.
