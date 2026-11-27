# Security Policy

## Supported versions

| Version | Supported |
|---------|-----------|
| 0.x     | Yes       |

## Reporting a vulnerability

**Do not open a public GitHub issue for security vulnerabilities.**

Please report security issues by emailing the maintainers directly (see the `package.json` author field). Include:

- A description of the vulnerability
- Steps to reproduce
- The potential impact
- Any suggested fix if you have one

We will acknowledge receipt within 48 hours and aim to release a fix within 14 days for critical issues.

## Scope

mutguard runs locally on developer machines and in CI environments. Key security considerations:

- **API key handling** — `ANTHROPIC_API_KEY` is read from environment variables or a local `.env` file. It is never logged or transmitted anywhere other than the Anthropic API.
- **Code execution** — `mutguard run` spawns `mvn` or `npx stryker` as subprocesses. Only use mutguard in projects you trust.
- **File writes** — `mutguard check` writes test stubs into your project's test files. Review the diffs before committing.
- **Git hook** — `mutguard install-hook` writes a shell script to `.git/hooks/pre-push`. Inspect the generated file before trusting it.

## Out of scope

- Vulnerabilities in Anthropic's API or the Claude model itself
- Issues in PIT, Stryker, Maven, or npm that are unrelated to mutguard's usage of them
