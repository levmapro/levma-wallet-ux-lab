# Repository instructions

## Isolation and preflight

Work in the dedicated `levmapro/levma-wallet-ux-lab` checkout. Keep the project independent of Nodance, including its code, dependencies, configuration, and credentials. At task start, verify the origin, active GitHub account, worktree status, current HEAD, and remote `main` against the approved task context. Perform development on the agreed development branch.

## Git identity

Before every authorized commit, verify the active GitHub account and the repository-local Git configuration. For maintainer work under `levmapro`, the expected local values are:

```text
user.name = LevMa
user.email = 254739739+levmapro@users.noreply.github.com
user.useConfigOnly = true
```

Run `git var GIT_AUTHOR_IDENT` and `git var GIT_COMMITTER_IDENT` and verify that both effective names and email addresses match the identity authorized for the task. Stop on any mismatch. Restore approved settings with `git config --local` when needed. Never modify global Git configuration.

## Development workflow

Use Node.js 24 LTS and npm. Keep TypeScript strict, follow [the local verification steps](README.md#develop-and-test), and inspect the resulting Git status and diff. Write public documentation and code comments in English. Keep the npm package private until publication is explicitly approved.

## Security

Use synthetic fixtures. Real wallet private keys, seed phrases, funds, transactions, production credentials, and mainnet transaction broadcasting are prohibited. Keep personal email addresses out of project files. Keep tests offline except for necessary local test traffic, and keep telemetry out of the project.
