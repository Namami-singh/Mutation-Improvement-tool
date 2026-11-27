# mutguard

AI-powered mutation score maintainer for Java and Node.js projects. Integrates into your developer workflow — runs on-demand or automatically on `git push` — and uses Claude to explain every surviving mutant and generate a ready-to-paste test that kills it.

Supports **PIT** (Java/Maven) and **Stryker** (JavaScript/TypeScript).

---

## Table of Contents

- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Installation](#installation)
- [Configuration](#configuration)
  - [API Key](#api-key)
  - [Node.js / Stryker projects](#nodejs--stryker-projects)
  - [Java / PIT projects](#java--pit-projects)
- [Commands](#commands)
  - [mutguard check](#mutguard-check)
  - [mutguard run](#mutguard-run)
  - [mutguard install-hook](#mutguard-install-hook)
- [Git Push Hook](#git-push-hook)
- [CI Integration](#ci-integration)
- [Running the Standalone Demo](#running-the-standalone-demo)
- [Project Structure](#project-structure)

---

## How it works

```
Your project
    │
    ├─ mutguard check          ← reads existing PIT/Stryker report
    │   or
    └─ mutguard run            ← triggers mutation tests, then analyzes

          │
          ▼
    Parse report
    (PIT XML  or  Stryker JSON)
          │
          ▼
    For each surviving mutant:
      • Read source lines around the mutation
      • Find the adjacent test file
      • Send context to Claude (streaming)
          │
          ▼
    Output per mutant:
      • WHY IT SURVIVED  — the specific assertion gap
      • SUGGESTED TEST   — ready-to-paste test stub (JUnit 5 / Jest / Mocha)
      • Score delta       — estimated improvement if test is added
          │
          ▼
    Exit 0  (score ≥ threshold)
    Exit 1  (score < threshold)  ← blocks git push if hook is installed
```

---

## Requirements

| Requirement | Version |
|---|---|
| Node.js | ≥ 18.0.0 |
| Anthropic API key | [console.anthropic.com](https://console.anthropic.com) |
| Java/Maven projects | Maven + PIT plugin in `pom.xml` |
| Node/TS projects | Stryker v5 or v6 |

---

## Installation

**Global install (recommended):**

```bash
npm install -g mutguard
```

**Or use without installing via npx:**

```bash
npx mutguard check
```

**Or clone and build locally:**

```bash
git clone https://github.com/mutguard
cd mutguard
npm install
npm run build
npm link          # makes `mutguard` available globally from this repo
```

---

## Configuration

### API Key

mutguard calls the Claude API for AI analysis. Set your Anthropic API key:

```bash
export ANTHROPIC_API_KEY=sk-ant-...
```

Add it to your shell profile (`~/.zshrc`, `~/.bashrc`) to persist it:

```bash
echo 'export ANTHROPIC_API_KEY=sk-ant-...' >> ~/.zshrc
source ~/.zshrc
```

If the key is missing, mutguard prints a clear error and exits. You can always run without AI using `--no-ai`.

---

### Node.js / Stryker projects

**1. Install Stryker in your project:**

```bash
npm install --save-dev @stryker-mutator/core @stryker-mutator/jest-runner
# or for TypeScript:
npm install --save-dev @stryker-mutator/core @stryker-mutator/typescript-checker
```

**2. Create a Stryker config (`stryker.config.mjs`) in your project root:**

```js
// stryker.config.mjs
export default {
  testRunner: 'jest',       // or 'mocha', 'vitest'
  reporters: ['json', 'clear-text'],
  coverageAnalysis: 'perTest',
};
```

**3. Run mutguard from your project root:**

```bash
cd /path/to/your-node-project
mutguard run
```

mutguard auto-detects `package.json` and knows to use Stryker.

**Report location:** mutguard looks for the Stryker JSON report at:
- `reports/mutation/mutation.json` (Stryker v6+)
- `reports/mutation/report.json`

If you use a custom `outDir` in your Stryker config, pass the report path explicitly or update the Stryker config to use the default location.

---

### Java / PIT projects

**1. Add the PIT plugin to your `pom.xml`:**

```xml
<plugin>
  <groupId>org.pitest</groupId>
  <artifactId>pitest-maven</artifactId>
  <version>1.15.3</version>
  <configuration>
    <outputFormats>
      <outputFormat>XML</outputFormat>
      <outputFormat>HTML</outputFormat>
    </outputFormats>
    <mutators>
      <mutator>DEFAULTS</mutator>
    </mutators>
  </configuration>
</plugin>

<!-- For JUnit 5, also add: -->
<dependency>
  <groupId>org.pitest</groupId>
  <artifactId>pitest-junit5-plugin</artifactId>
  <version>1.2.1</version>
</dependency>
```

**2. Run mutguard from your project root:**

```bash
cd /path/to/your-java-project
mutguard run
```

mutguard auto-detects `pom.xml` and knows to use PIT.

**Report location:** `target/pit-reports/**/mutations.xml` — the most recent run is used automatically.

---

## Commands

### `mutguard check`

Reads the most recent mutation report in the current project and runs AI analysis. Does **not** re-run mutation tests.

```
mutguard check [options]
```

| Flag | Default | Description |
|---|---|---|
| `-t, --threshold <n>` | `80` | Minimum passing score (0–100). Exit 1 if below. |
| `--max-mutants <n>` | `20` | Cap on mutants sent to AI per run |
| `--no-ai` | off | Skip Claude, show raw surviving mutants only |
| `--json` | off | Machine-readable JSON output to stdout |
| `-p, --project-dir <dir>` | `cwd` | Target project root |

**Examples:**

```bash
# Standard check against the current directory
mutguard check

# Custom threshold — fail if below 90%
mutguard check --threshold 90

# Check a specific project from anywhere
mutguard check -p /path/to/my-project

# No AI, just list surviving mutants
mutguard check --no-ai

# Pipe JSON to another tool
mutguard check --json | jq '.report.score'
```

**Exit codes:**

| Code | Meaning |
|---|---|
| `0` | Score is at or above threshold |
| `1` | Score is below threshold, or an error occurred |
| `2` | No mutation report found |

---

### `mutguard run`

Triggers mutation tests first (PIT or Stryker), then runs `check`. Use this when you want a fresh report.

```
mutguard run [options]
```

Supports all flags from `check`, plus:

| Flag | Default | Description |
|---|---|---|
| `--changed-only` | off | Only mutate files changed vs `origin/main` (Stryker only) |
| `--timeout <ms>` | `300000` | Mutation run timeout in milliseconds |

**Examples:**

```bash
# Full mutation run + AI analysis
mutguard run

# Only test files changed in this branch (faster in PRs)
mutguard run --changed-only

# Longer timeout for large Java projects
mutguard run --timeout 600000
```

---

### `mutguard install-hook`

Writes a `pre-push` git hook to `.git/hooks/pre-push`. The hook runs `mutguard check` before every `git push` and blocks the push if the mutation score is below the threshold.

```
mutguard install-hook [options]
```

| Flag | Default | Description |
|---|---|---|
| `--threshold <n>` | `80` | Score threshold baked into the hook |
| `--no-ai` | off | Hook checks score only, no AI (faster for push-time gating) |
| `--force` | off | Overwrite an existing pre-push hook |
| `-p, --project-dir <dir>` | `cwd` | Project root (must contain `.git/`) |

**Examples:**

```bash
# Install hook with default 80% threshold + AI suggestions
mutguard install-hook

# Strict gate, no AI overhead on push
mutguard install-hook --threshold 90 --no-ai

# Overwrite an existing hook
mutguard install-hook --force

# Install in a different repo
mutguard install-hook -p /path/to/other-repo
```

To remove the hook later:

```bash
rm .git/hooks/pre-push
```

To bypass the hook for a single push:

```bash
git push --no-verify
```

---

## Git Push Hook

After running `mutguard install-hook`, every `git push` automatically checks the mutation score:

```
$ git push origin feature/my-feature

mutguard: checking mutation score before push...

  mutguard — Mutation Analysis
────────────────────────────────────────────────────────────
  Score:     64%   Threshold: 80%   Status: FAIL
  Survived:  7   Killed: 12   Total: 19
────────────────────────────────────────────────────────────

─── Mutant 1 / 7 ────────────────────────────────────────────
  File:  src/calculator.ts
  Line:  42
  Type:  ConditionalExpression
  Code:  x > 0  →  true

  WHY IT SURVIVED
  The test only checks that the function returns a number.
  It never asserts the specific output when x equals 0.

  SUGGESTED TEST (jest)
  ┌──────────────────────────────────────────────────────────┐
  │ it('returns 0 when input is exactly 0', () => {          │
  │   expect(calculate(0)).toBe(0);                          │
  │ });                                                      │
  └──────────────────────────────────────────────────────────┘

Push blocked: mutation score below 80% threshold.
Fix the gaps above or bypass with: git push --no-verify
```

---

## CI Integration

Use `mutguard check --json` to get machine-readable output for CI pipelines.

**GitHub Actions example:**

```yaml
name: Mutation Score Gate

on: [push, pull_request]

jobs:
  mutation:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: '20'

      - name: Install dependencies
        run: npm ci

      - name: Run Stryker
        run: npx stryker run

      - name: Check mutation score
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
        run: npx mutguard check --threshold 80 --max-mutants 10
```

For Java with Maven:

```yaml
      - name: Run PIT
        run: mvn org.pitest:pitest-maven:mutationCoverage

      - name: Check mutation score
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
        run: npx mutguard check --threshold 80
```

Set `ANTHROPIC_API_KEY` as a repository secret in GitHub → Settings → Secrets and variables → Actions.

---

## Running the Standalone Demo

The repository includes fixture reports so you can try mutguard without needing a real Java or Node.js project.

### Step 1 — Clone and build

```bash
git clone https://github.com/mutguard
cd mutguard
npm install
npm run build
```

### Step 2 — Create a mock Node.js project

```bash
mkdir /tmp/demo-node
cd /tmp/demo-node

# Minimal package.json so mutguard detects it as a Node/Stryker project
echo '{ "devDependencies": { "jest": "^29.0.0" } }' > package.json

# Create a source file that matches the fixture report
mkdir src
cat > src/calculator.ts << 'EOF'
export function calculate(x: number): number {
  if (x > 0) {
    return x * 2;
  }
  return 0;
}

export function isPositive(x: number): boolean {
  return x > 0;
}
EOF

# Create a test file (mutguard will include it in the AI prompt)
cat > src/calculator.test.ts << 'EOF'
import { calculate } from './calculator';

it('doubles positive numbers', () => {
  expect(calculate(5)).toBe(10);
});
EOF

# Copy the fixture Stryker report
mkdir -p reports/mutation
cp /path/to/mutguard/tests/fixtures/stryker-v6.json reports/mutation/mutation.json
```

### Step 3 — Run without AI (no API key needed)

```bash
node /path/to/mutguard/bin/mutguard.js check --no-ai -p /tmp/demo-node
```

Expected output:

```
  mutguard — Mutation Analysis
────────────────────────────────────────────────────────────
  Score:     33%   Threshold: 80%   Status: FAIL
  Survived:  2   Killed: 1   Total: 3
────────────────────────────────────────────────────────────

─── Mutant 1 / 2 ────────────────────────────────────────────
  File:  src/calculator.ts
  Line:  5
  Type:  ConditionalExpression
  Code:  x > 0  →  true
  Tests: should return zero for negative input

─── Mutant 2 / 2 ────────────────────────────────────────────
  File:  src/validator.ts
  Line:  3
  Type:  BooleanLiteral
  Code:  true  →  false
  ⚠  No test reached this line
```

### Step 4 — Run with AI analysis

```bash
export ANTHROPIC_API_KEY=sk-ant-...
node /path/to/mutguard/bin/mutguard.js check -p /tmp/demo-node
```

Claude will stream an explanation and a Jest test stub for each surviving mutant.

### Step 5 — Try the Java fixture

```bash
mkdir /tmp/demo-java
cd /tmp/demo-java

# Minimal pom.xml so mutguard detects Java/PIT
cat > pom.xml << 'EOF'
<project>
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.example</groupId>
  <artifactId>demo</artifactId>
  <version>1.0</version>
  <dependencies>
    <dependency>
      <groupId>org.junit.jupiter</groupId>
      <artifactId>junit-jupiter</artifactId>
      <version>5.10.0</version>
    </dependency>
  </dependencies>
</project>
EOF

# Create source file matching the fixture report
mkdir -p src/main/java/com/example
cat > src/main/java/com/example/Calculator.java << 'EOF'
package com.example;

public class Calculator {
    public int add(int a, int b) {
        return a + b;
    }
    public int multiply(int a, int b) {
        return a * b;
    }
}
EOF

# Copy the PIT XML fixture into the expected report location
mkdir -p target/pit-reports/202408311500
cp /path/to/mutguard/tests/fixtures/pit-mutations.xml \
   target/pit-reports/202408311500/mutations.xml

node /path/to/mutguard/bin/mutguard.js check --no-ai -p /tmp/demo-java
```

### Step 6 — Try the JSON output

```bash
node /path/to/mutguard/bin/mutguard.js check --no-ai --json -p /tmp/demo-node | python3 -m json.tool
```

---

## Project Structure

```
mutguard/
├── bin/
│   └── mutguard.js              # CLI entry point (#!/usr/bin/env node)
├── src/
│   ├── types.ts                 # shared interfaces and MutguardError
│   ├── cli/
│   │   ├── index.ts             # commander root, registers all commands
│   │   └── commands/
│   │       ├── check.ts         # mutguard check
│   │       ├── run.ts           # mutguard run
│   │       └── install-hook.ts  # mutguard install-hook
│   ├── detector/
│   │   └── project-detector.ts  # pom.xml → java-pit, package.json → node-stryker
│   ├── runner/
│   │   ├── pit-runner.ts        # spawns: mvn pitest:mutationCoverage
│   │   └── stryker-runner.ts    # spawns: npx stryker run
│   ├── parser/
│   │   ├── pit-xml-parser.ts    # PIT mutations.xml → MutationReport
│   │   └── stryker-json-parser.ts  # Stryker v5 + v6 JSON → MutationReport
│   ├── context/
│   │   └── context-builder.ts   # reads source ±15 lines, finds test file
│   ├── ai/
│   │   └── analyzer.ts          # Claude streaming API, prompt + response parse
│   ├── output/
│   │   └── renderer.ts          # chalk terminal output + JSON serialization
│   └── hook/
│       └── hook-installer.ts    # writes .git/hooks/pre-push
├── tests/
│   ├── fixtures/
│   │   ├── stryker-v6.json
│   │   ├── stryker-v5.json
│   │   └── pit-mutations.xml
│   ├── parser.test.ts
│   ├── detector.test.ts
│   └── context-builder.test.ts
├── package.json
└── tsconfig.json
```

  Common options across all three commands:
  - -t <n> — score threshold (default 80)
  - --no-ai — skip AI analysis, just show surviving mutants
  - --no-apply — preview stubs without writing files (check only)
  - --json — machine-readable output
---

## License

MIT
