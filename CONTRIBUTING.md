# Contributing

Use a dedicated checkout of `levmapro/levma-wallet-ux-lab`, Node.js 24 LTS, and npm. Follow the [setup and verification commands](README.md#install-from-a-local-checkout).

- Confirm the origin, active GitHub account, clean worktree, and agreed base before starting. Use the agreed `dev/*` branch for development and keep `main` out of the local edit workflow.
- Keep changes focused. Add a regression test when changing scenario behavior and keep fixtures synthetic and deterministic.
- Write documentation and code comments in English. Update the [changelog](CHANGELOG.md) if a change affects users.
- Run the [local checks](README.md#develop-and-test) and review the diff before handing off changes.
- Before any authorized commit, follow the repository-local identity verification in [AGENTS.md](AGENTS.md). Follow the [security policy](SECURITY.md) for sensitive reports.

Keep the npm package private until publication is explicitly approved.
