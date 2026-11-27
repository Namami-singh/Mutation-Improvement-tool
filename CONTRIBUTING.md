# Contributing to mutguard

Thank you for your interest in contributing! Here's how to get started.

## Development setup

```bash
fork the repo
git clone https://github.com/mutguard
cd mutguard
npm install
npm run build
npm run test
```

Use `npm run dev -- <command>` to run directly from TypeScript source without a build step.

## Project structure

```
src/
  ai/           Claude API integration
  cli/          Commander commands (check, run, install-hook)
  context/      Source snippet + test file discovery
  detector/     Project type and report path detection
  hook/         Git pre-push hook installer
  output/       Terminal rendering and JSON output
  parser/       PIT XML and Stryker JSON parsers
  patch/        Test stub writer and verifier
  runner/       PIT and Stryker subprocess runners
tests/
  fixtures/     Sample PIT and Stryker reports for unit tests
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for a full deep-dive.

## Making changes

1. Fork the repo and create a branch: `git checkout -b feat/my-change`
2. Make your changes with tests where appropriate.
3. Run `npm run lint` (TypeScript check) and `npm test` before pushing.
4. Open a pull request against `main`.

## Pull request guidelines

- Keep PRs focused — one feature or fix per PR.
- Add or update tests for any changed behavior.
- Do not change `package-lock.json` manually.
- If adding a new CLI flag, update `README.md`.

## Reporting bugs

Open a GitHub issue with:
- mutguard version (`mutguard --version`)
- Node.js version (`node --version`)
- Project type (Java/PIT or Node/Stryker)
- The command you ran and the full error output

## Suggesting features

Open a GitHub issue describing the use case and expected behavior. Check [ARCHITECTURE.md § Known Issues & Roadmap](ARCHITECTURE.md#20-known-issues--roadmap) first to see if it's already tracked.

## Code style

- TypeScript strict mode is enforced — `npm run lint` must pass.
- No `any` without a comment explaining why.
- Tests live in `tests/` and use Vitest.
- Comments only where the *why* is non-obvious.

## License

By contributing you agree that your contributions will be licensed under the [MIT License](LICENSE).
