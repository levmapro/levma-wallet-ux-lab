# Architecture

The package emits native ES modules and TypeScript declarations. The public entry point, `src/index.ts`, exposes the rejected-signature scenario wired to a synthetic wallet. The project has zero npm runtime dependencies.

| Area             | Role                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/`      | Defines the scenario identifier and asynchronous run contract.                                                                                                |
| `src/wallet/`    | Defines the message signer interface and the rejection error.                                                                                                 |
| `src/adapters/`  | Supplies an in-memory message signer that always rejects with the expected error.                                                                             |
| `src/scenarios/` | Requests a signature for a fixed synthetic message and reports the expected rejection. Unexpected errors propagate and apparent success fails the scenario.   |
| `tests/unit/`    | Exercises expected and unexpected results.                                                                                                                    |
| `tests/e2e/`     | Exercises the emitted modules in Chromium. A process-level seccomp filter denies IP networking, and Playwright fulfills page requests with local build files. |
| `examples/`      | Shows how to import and invoke the compiled package in Node.js.                                                                                               |

The initial public API consists of `rejectedSignatureScenario.id` and `rejectedSignatureScenario.run()`, which resolves to `'rejected'`. This fixture performs no signing, wallet discovery, transaction creation, or RPC calls. See the [roadmap](../ROADMAP.md) for planned scenarios.
