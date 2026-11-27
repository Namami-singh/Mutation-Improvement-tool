# Mutguard — Full Architecture & Implementation Reference

**Version:** 0.1.0
**Stack:** Node.js ≥ 18, TypeScript (ESM), Claude Sonnet AI

---

## Table of Contents

1. [Purpose & Problem Statement](#1-purpose--problem-statement)
2. [High-Level Architecture](#2-high-level-architecture)
3. [Repository Layout](#3-repository-layout)
4. [Type System (`src/types.ts`)](#4-type-system-srctypests)
5. [CLI Entry Point (`src/cli/index.ts`)](#5-cli-entry-point-srccliindexts)
6. [Commands](#6-commands)
   - [check](#61-check-command)
   - [run](#62-run-command)
   - [install-hook](#63-install-hook-command)
7. [Project Detection (`src/detector/`)](#7-project-detection-srcdetector)
8. [Report Parsers (`src/parser/`)](#8-report-parsers-srcparser)
   - [Stryker JSON Parser](#81-stryker-json-parser)
   - [PIT XML Parser](#82-pit-xml-parser)
9. [Context Builder (`src/context/`)](#9-context-builder-srccontext)
10. [AI Analyzer (`src/ai/`)](#10-ai-analyzer-srcai)
    - [System Prompt](#101-system-prompt)
    - [User Prompt Construction](#102-user-prompt-construction)
    - [Streaming & Response Parsing](#103-streaming--response-parsing)
    - [Retry Mechanism](#104-retry-mechanism)
11. [Patch Service (`src/patch/patch-service.ts`)](#11-patch-service-srcpatchpatch-servicets)
12. [Verifier (`src/patch/verifier.ts`)](#12-verifier-srcpatchverifierts)
13. [Mutation Runners (`src/runner/`)](#13-mutation-runners-srcrunner)
14. [Hook Installer (`src/hook/`)](#14-hook-installer-srchook)
15. [Output / Renderer (`src/output/`)](#15-output--renderer-srcoutput)
16. [Demo Project (`demo/`)](#16-demo-project-demo)
17. [End-to-End Flow (verify + apply path)](#17-end-to-end-flow-verify--apply-path)
18. [Error Catalogue](#18-error-catalogue)
19. [Environment Variables](#19-environment-variables)
20. [Known Issues & Roadmap](#20-known-issues--roadmap)

---

## 1. Purpose & Problem Statement

Mutation testing tools (PIT for Java, Stryker for JS/TS) introduce small code changes ("mutants") and check whether existing tests catch each change. A **surviving mutant** means a test gap: some behavior is not asserted. Without guidance, developers must manually read each surviving mutant, understand the gap, and write a new test.

**mutguard** automates the last two steps:

1. It reads the mutation report produced by PIT or Stryker.
2. For each surviving mutant it builds a rich context (source code snippet + adjacent test file).
3. It calls Claude (streaming) with that context and asks for an explanation + ready-to-paste test stub.
4. It **writes the stub directly into the test file** — no copy-pasting.
5. Before writing, it runs the stub in a temporary test file to confirm it compiles and passes.
6. If the stub fails, it feeds the error output back to Claude and retries (up to 5 attempts).

---

## 2. High-Level Architecture

```
mutguard check / run
        │
        ├─ detectProject(dir)
        │     └─ pom.xml → java-pit
        │     └─ package.json → node-stryker
        │
        ├─ findReportPath(dir, projectType)
        │     └─ newest mtime PIT XML / Stryker JSON
        │
        ├─ parse(reportPath) → MutationReport
        │
        ├─ selectMutants(survivors, max)   ← sorted by MUTATOR_DIFFICULTY score
        │
        └─ for each mutant (verify+apply mode):
              │
              ├─ buildContext(mutant, dir) → MutantContext
              │     ├─ source ±15 lines
              │     ├─ find adjacent test file
              │     └─ detect language + test framework
              │
              └─ verify-loop (up to 5 attempts):
                    ├─ analyzeMutant(ctx, retryCtx?) → AnalysisResult
                    │     └─ Claude streaming → explanation + testStub
                    ├─ writeTempTest(stub, testFile)
                    ├─ runTestFile(tempPath)   ← npx jest / vitest / mocha / mvn test
                    ├─ if passed → applyTestStubs() → write to real test file
                    └─ if failed → feed error back as retryCtx, loop
```

---

## 3. Repository Layout

```
mutguard/
├── bin/
│   └── mutguard.js              # #!/usr/bin/env node  —  compiled entry
├── src/
│   ├── types.ts                 # All shared interfaces + MutguardError
│   ├── cli/
│   │   ├── index.ts             # commander root, registers 3 commands
│   │   └── commands/
│   │       ├── check.ts         # mutguard check (core orchestration)
│   │       ├── run.ts           # mutguard run (triggers runner then check)
│   │       └── install-hook.ts  # mutguard install-hook
│   ├── detector/
│   │   └── project-detector.ts  # detectProject + findReportPath
│   ├── runner/
│   │   ├── stryker-runner.ts    # spawns npx stryker run
│   │   └── pit-runner.ts        # spawns mvn pitest:mutationCoverage
│   ├── parser/
│   │   ├── stryker-json-parser.ts  # v5 (files) + v6/v8 (mutants array) JSON
│   │   └── pit-xml-parser.ts       # PIT mutations.xml via xml2js
│   ├── context/
│   │   └── context-builder.ts   # source snippet + test file discovery
│   ├── ai/
│   │   └── analyzer.ts          # Claude streaming, prompt build, retry ctx
│   ├── patch/
│   │   ├── patch-service.ts     # applyTestStubs — import merge + file write
│   │   └── verifier.ts          # writeTempTest + runTestFile + cleanup
│   ├── output/
│   │   └── renderer.ts          # chalk terminal output + JSON
│   └── hook/
│       └── hook-installer.ts    # writes .git/hooks/pre-push
├── tests/
│   ├── fixtures/
│   │   ├── stryker-v5.json
│   │   ├── stryker-v6.json
│   │   └── pit-mutations.xml
│   ├── parser.test.ts
│   ├── detector.test.ts
│   └── context-builder.test.ts
├── demo/                        # standalone Stryker project with weak tests
│   ├── src/calculator.ts
│   ├── src/calculator.test.ts
│   ├── src/validator.ts
│   ├── src/validator.test.ts
│   ├── stryker.config.json
│   └── reports/mutation/mutation.json   # pre-generated report
├── package.json
└── tsconfig.json
```

---

## 4. Type System (`src/types.ts`)

Every module communicates through these shared interfaces:

```ts
type ProjectType = 'java-pit' | 'node-stryker';
type MutantStatus = 'Survived' | 'NoCoverage';
type Language    = 'java' | 'typescript' | 'javascript';
type TestFramework = 'junit5' | 'jest' | 'mocha' | 'vitest' | 'unknown';
```

**`SurvivingMutant`** — one surviving or uncovered mutant from the report:

| Field | Description |
|---|---|
| `id` | Stryker numeric ID or `file:line:mutator` for PIT |
| `file` | Repo-relative source file path |
| `location` | `{ startLine, endLine, startColumn?, endColumn? }` |
| `mutatorName` | Short type label (e.g. `ConditionalExpression`) |
| `originalCode` | Text before mutation |
| `mutatedCode` | Text after mutation (the replacement) |
| `status` | `Survived` or `NoCoverage` |
| `coveredByTests` | Test names that ran over this line |

**`MutationReport`** — parsed summary from a report file:

| Field | Description |
|---|---|
| `projectType` | `java-pit` or `node-stryker` |
| `totalMutants` | Count after excluding `Ignored`, `CompileError`, `Pending` |
| `killedMutants` | Count of `Killed` + `Timeout` |
| `survivingMutants` | Array of `SurvivingMutant` |
| `score` | `round(killed / total * 100)` |

**`MutantContext`** — runtime context assembled per mutant before the AI call:

| Field | Description |
|---|---|
| `mutant` | The `SurvivingMutant` |
| `sourceSnippet` | ±15 source lines with line numbers |
| `testFileContent` | First 300 lines of the test file (if found) |
| `testFilePath` | Repo-relative path of the test file |
| `testFileBindings` | Top-level imported names already in scope |
| `language` | Inferred from file extension |
| `testFramework` | Inferred from `package.json` or `pom.xml` |

**`AnalysisResult`** — Claude's answer per mutant:

| Field | Description |
|---|---|
| `mutant` | The original `SurvivingMutant` |
| `explanation` | Plain-text "why it survived" |
| `testStub` | Complete, ready-to-paste test code |
| `estimatedScoreDelta` | `round(1 / total * 100, 1)` percentage points |

**`RetryContext`** — passed back to Claude on failed verification attempts:

| Field | Description |
|---|---|
| `attemptNumber` | Which attempt just failed |
| `previousStub` | The stub that was generated |
| `failureOutput` | Last 2000 chars of the test runner output |

**`MutguardError`** extends `Error` with a `code` string for machine-readable error classification.

---

## 5. CLI Entry Point (`src/cli/index.ts`)

Uses **commander** to register three sub-commands:

```
mutguard check          → runCheck()
mutguard run            → runMutations()
mutguard install-hook   → runInstallHook()
```

`dotenv.config()` is called at startup so `.env` in the working directory is automatically loaded (useful for setting `ANTHROPIC_API_KEY` locally without exporting it in the shell).

---

## 6. Commands

### 6.1 `check` Command

**File:** `src/cli/commands/check.ts`

The central orchestrator. Two major code paths:

#### Path A: `ai=true, apply=true` (default — verify + write)

For each selected mutant:
1. Build context via `buildContext()`.
2. Enter a loop of up to `MAX_VERIFY_ATTEMPTS = 5`:
   - Call `analyzeMutant()` (Claude streaming).
   - Write a temporary test file with `writeTempTest()`.
   - Run the test file with `runTestFile()`.
   - If it **passes** → call `applyTestStubs()` to write into the real test file; mark mutant as killed; break.
   - If it **fails** → capture the last 2000 chars of output as `retryCtx`; pass to next iteration so Claude sees what went wrong.
3. If still not killed after 5 attempts → log as skipped.

#### Path B: `ai=true, apply=false` (preview mode)

Gathers all analyses and renders them to stderr without writing any files.

#### Path C: `ai=false` (no-AI mode)

Prints only the mutant headers (file, line, type, code diff) with no AI call.

#### Mutant Selection

```ts
const MUTATOR_DIFFICULTY: Record<string, number> = {
  StringLiteral: 1,       // easiest
  BooleanSubstitution: 1,
  ArithmeticOperator: 2,
  EqualityOperator: 3,
  ConditionalExpression: 4,
  BlockStatement: 5,
  ObjectLiteral: 6,       // hardest
};
```

`selectMutants()` sorts survivors by `mutantDifficultyScore()` (type difficulty + NoCoverage penalty of +4 + code-length penalty of +1) and takes the `N` easiest. This maximises the number of mutants killed per AI budget.

`N` is computed as the exact delta to the threshold unless `--max-mutants` is explicitly set.

#### Context temp file (`.mutguard-ctx.json`)

Before each AI call, the current top-level bindings of each test file are written to `.mutguard-ctx.json` in the project root. This gives Claude (via the prompt) an up-to-date view of what's already declared in scope, reducing duplicate `require`/`import` statements. The file is deleted after all patching is complete.

---

### 6.2 `run` Command

**File:** `src/cli/commands/run.ts`

1. `detectProject()` to find the project type.
2. Dispatch to `runPit()` or `runStryker()`.
3. If the runner succeeds, call `runCheck()` with the same options.

All options from `check` are inherited. Additional options:

| Option | Default | Description |
|---|---|---|
| `--changed-only` | off | Stryker only: generates a temp config mutating only git-diff files |
| `--timeout <ms>` | 300000 | Subprocess timeout |

---

### 6.3 `install-hook` Command

**File:** `src/cli/commands/install-hook.ts` → delegates to `src/hook/hook-installer.ts`

Writes `.git/hooks/pre-push` as a bash script that:
- Checks whether `mutguard` is on `PATH`; falls back to `npx --yes mutguard@latest`.
- Calls `mutguard check --threshold N [--no-ai]`.
- Exits 1 (blocking the push) if the score is below threshold.

The file is `chmod 0o755` after writing.

---

## 7. Project Detection (`src/detector/`)

**File:** `src/detector/project-detector.ts`

**`detectProject(dir)`**

| Signal | Result |
|---|---|
| `pom.xml` present | `java-pit` |
| `package.json` present | `node-stryker` |
| Neither | Throws `MutguardError('NO_PROJECT_DETECTED')` |

**`findReportPath(dir, projectType)`**

For `java-pit`:
- Glob: `**/target/pit-reports/**/mutations.xml`
- Picks the file with the newest `mtime` (most recent run).

For `node-stryker`:
- Tries `reports/mutation/mutation.json` then `reports/mutation/report.json`.
- Fallback glob: `stryker-tmp/**/reports/mutation.json` (newest by `mtime`).
- Throws `NO_REPORT_FOUND` if nothing is found.

---

## 8. Report Parsers (`src/parser/`)

Both parsers produce a normalized `MutationReport`. Score formula in both:
```
score = total === 0 ? 100 : Math.round(killed / total * 100)
```

### 8.1 Stryker JSON Parser

**File:** `src/parser/stryker-json-parser.ts`

Handles three Stryker schema generations:

| Version | Shape | Detection |
|---|---|---|
| v6 / v8 | `{ schemaVersion, mutants[] }` | `schemaVersion` key present |
| v5 | `{ files: { [path]: { mutants[] } } }` | `files` key present |

**Status handling:**

| Stryker status | mutguard treatment |
|---|---|
| `Killed`, `Timeout` | Killed (increments `killed`) |
| `Survived`, `NoCoverage` | Surviving (added to `survivingMutants`) |
| `Ignored`, `CompileError`, `Pending` | Excluded from both `total` and `killed` |
| Any other | Treated as killed (conservative) |

Fields mapped per mutant: `id`, `fileName`/file key, `location` (start/end line+column), `mutatorName`, `original` → `originalCode`, `replacement` → `mutatedCode`, `coveredBy` → `coveredByTests`.

### 8.2 PIT XML Parser

**File:** `src/parser/pit-xml-parser.ts`

Uses **xml2js** to parse `mutations.xml`. Processes `<mutation>` elements where `detected="false"`.

**Module prefix detection:** Walks the report path up to the segment named `target`, then computes the relative path from `projectDir`. This handles multi-module Maven projects (e.g. `srv/target/pit-reports/…` → prefix `srv/`).

**Source file path reconstruction:**
```
<modulePrefix>src/main/java/<classPath>/<sourceFile>
```

**Mutator name normalization:** Full FQNs like `org.pitest.mutationtest.engine.gregor.mutators.ConditionalsBoundaryMutator` are shortened to `CONDITIONALS_BOUNDARY` via the `MUTATOR_SHORT_NAMES` map or by stripping the package and `Mutator` suffix.

**Status mapping:**
- `status="NO_COVERAGE"` or `numberOfTestsRun="0"` → `NoCoverage`
- All other undetected → `Survived`

---

## 9. Context Builder (`src/context/`)

**File:** `src/context/context-builder.ts`

**`buildContext(mutant, projectDir) → MutantContext`**

Step-by-step:

1. **Language detection** — from file extension: `.java` → `java`, `.ts`/`.tsx` → `typescript`, otherwise `javascript`.

2. **Test framework detection** — reads `package.json` devDependencies:
   - `vitest` → `vitest`
   - `jest` / `@jest/core` → `jest`
   - `mocha` → `mocha`
   - For Java: checks `pom.xml` for `junit-jupiter` → `junit5`.

3. **Source snippet** — reads `±15` lines around `startLine` (clamped to file bounds), max 80 lines, with line numbers prepended.

4. **Test file discovery** — `findTestFile()`:
   - **JavaScript/TypeScript**: checks `<stem>.test.ts`, `<stem>.spec.ts`, `<stem>.test.js`, `<stem>.spec.js` in the same directory, then `__tests__/<stem>.*`, then falls back to a glob `**/<stem>.{test,spec}.{js,ts,tsx,jsx}` over the whole project, preferring matches under a `tests?` or `__tests__` directory.
   - **Java**: replaces `src/main/java/` with `src/test/java/` and tries `<ClassName>Test.java`, `<ClassName>Tests.java`, `<ClassName>Spec.java`; falls back to a glob over the test tree for any file containing the class name.

5. **Test file bindings** — extracts top-level declared names from the test file header (before the first `describe`/`it`/`test`):
   - ESM: `import { A, B } from '...'` and `import Default from '...'`
   - CJS: `const { A, B } = require(...)` and `const X = require(...)`
   These are passed to the AI so it can avoid re-declaring already-imported names.

6. Test file content is capped at **300 lines** to stay within Claude's context limits.

---

## 10. AI Analyzer (`src/ai/`)

**File:** `src/ai/analyzer.ts`

**Model:** `claude-sonnet-4-6`
**Transport:** Anthropic SDK `messages.stream` (SSE streaming)

### 10.1 System Prompt

Instructs Claude to:
- Explain why the mutant survived (specific assertion gap, 1-3 sentences).
- Generate a ready-to-paste test that kills it.
- For JS/TS: always wrap every `it()`/`test()` in a self-contained `describe()` with its own `beforeEach`/`afterEach` (using `sinon.createSandbox()`), and never reference outer-scope variables.
- Never include line numbers, mutant IDs, or mutation type names in test descriptions — write tests as production code, not as "kill mutant 42".

### 10.2 User Prompt Construction

**`buildUserPrompt(ctx, retryCtx?)`** assembles:

1. Mutant metadata (file, line, type, original→mutated, NoCoverage note, covering tests).
2. Source snippet in a fenced code block.
3. Existing test file content (if found) + already-declared bindings.
4. Module style detection (`detectModuleStyle()` checks for `import` statements → ESM; `require()` → CJS). Injects an ESM or CJS example pattern to force the correct module style.
5. If `retryCtx` is present: the previous stub and its failure output, explicitly telling Claude to fix every error and not repeat the same mistake.
6. Required response format:
   ```
   ### Why this mutant survived
   <explanation>
   
   ### Suggested test (<framework>)
   ```<lang>
   <stub>
   ```
   ```

### 10.3 Streaming & Response Parsing

The function iterates `content_block_delta` events from the stream and accumulates `fullText`. On completion, `parseResponse()` extracts:

- `explanation`: text between `### Why this mutant survived` and the next `###`.
- `testStub`: code inside the fenced block after `### Suggested test`. Includes a fallback regex for truncated responses (no closing fence).

`estimatedScoreDelta = round(1 / totalMutants * 100, 1)`.

### 10.4 Retry Mechanism

Controlled from `check.ts`. Up to `MAX_VERIFY_ATTEMPTS = 5`:

- If `testStub` is empty after parsing → retry with a message telling Claude it must include a fenced code block.
- If `writeTempTest + runTestFile` fails → retry passing the last 2000 chars of test runner output as `retryCtx.failureOutput`.
- `retryCtx.previousStub` lets Claude see exactly what it generated last time.

Only the **first attempt's** `AnalysisResult` is added to the `analyses` array (to avoid inflating the summary score delta).

---

## 11. Patch Service (`src/patch/patch-service.ts`)

**`applyTestStubs(analyses, projectDir) → PatchResult`**

Groups analyses by their target test file, then patches each file.

#### JavaScript / TypeScript patching (`patchJsFile`)

1. **Import merging (ESM)**:
   - Parses all existing `import { … } from '…'` declarations.
   - For each `import` in the stub: finds missing symbols.
   - If the source already has an import from that module → rewrites it to include the new symbols.
   - If new source → appends a new import line after the last existing import.
   - For **CJS** files: `require()` calls inside the stub body are self-contained; no hoisting.

2. **Stub body filtering**:
   - ESM: strips `import` lines (already merged above) and any stray `require()` calls.
   - CJS: strips `require()` re-declarations for names already bound at file scope.

3. **Deduplication**: key is `(sourceFile, startLine)` — only one stub per unique source line.

4. **Appending**: each stub is preceded by `// mutguard: auto-generated stubs` and appended at the end of the file.

#### Java patching (`patchJavaFile`)

1. Merges `import …;` lines after the last existing import (or after `package`).
2. Extracts `@Test` method bodies, strips class wrappers.
3. De-duplicates by method name (skips if method already present in file).
4. Inserts indented method bodies before the last closing brace `}` of the test class.

---

## 12. Verifier (`src/patch/verifier.ts`)

**`writeTempTest(stub, targetTestFile, mutantId, language, testFramework) → TempTestHandle`**

Creates a temporary test file alongside the real test file:

- **JS/TS**: reads the entire existing test file, appends the stub below it (so the stub has access to all top-level bindings already declared), writes to `mutguard-temp-<sanitizedId>.test.ts`.
- **Java**: wraps the stub in a standalone `public class MutguardTemp_<id>` with the correct `package` declaration and standard JUnit 5 imports, writes to `MutguardTemp_<id>.java`.

**`runTestFile(tempPath, projectDir, language, testFramework, className?) → VerifyResult`**

Runs the temp file using the project's own test runner:

| Framework | Command |
|---|---|
| `jest` | `npx jest --testPathPattern <filename> --no-coverage --forceExit` |
| `vitest` | `npx vitest run <tempPath> --reporter=verbose` |
| `mocha` | `npx mocha <tempPath>` |
| `junit5` | `mvn test -pl <moduleRelPath> -Dtest=<ClassName> -q -fae` |

Maven module is detected by walking up the directory tree from the temp file looking for a `pom.xml`.

**`cleanupTempFile(tempPath)`** — unconditional `unlink` (swallows errors).

All operations emit diagnostic lines to `stderr` with timestamps for observability.

---

## 13. Mutation Runners (`src/runner/`)

Both runners use **execa** with `stdio: 'inherit'` so live output streams to the terminal.

### Stryker Runner

**File:** `src/runner/stryker-runner.ts`

Command: `npx stryker run [--config <tempConfigPath>]`

`--changed-only` mode:
1. `git diff --name-only origin/main...HEAD` to get changed JS/TS files.
2. Writes a temp `mutguard-stryker-<timestamp>.config.mjs` with `mutate: [<changedFiles>]`.
3. Passes `--config` flag to Stryker.
4. Deletes the temp config in a `finally` block.

### PIT Runner

**File:** `src/runner/pit-runner.ts`

Command: `mvn org.pitest:pitest-maven:mutationCoverage -DtimeoutFactor=1.5`

No changed-files support (PIT's incremental mode is managed differently via Maven).

---

## 14. Hook Installer (`src/hook/`)

**File:** `src/hook/hook-installer.ts`

Generates a bash pre-push hook that:
- Detects whether `mutguard` is on PATH; falls back to `npx --yes mutguard@latest`.
- Runs `mutguard check --threshold N [--no-ai]`.
- Blocks the push (exit 1) if score is below threshold.

Guards:
- Verifies `.git/` exists in `projectDir`.
- Refuses to overwrite an existing hook unless `--force` is passed.

---

## 15. Output / Renderer (`src/output/`)

**File:** `src/output/renderer.ts`

All human-readable output goes to **stderr**. Only `--json` writes to **stdout**.

| Function | Output |
|---|---|
| `renderScoreBanner` | Score %, threshold, PASS/FAIL, mutant counts |
| `renderMutantHeader` | File, line, type, original→mutated diff, covering tests, NoCoverage warning |
| `renderStreamChunk` | Passes Claude streaming chunks directly to `process.stderr` |
| `renderAnalysis` | Boxed test stub + estimated score impact |
| `renderApplied` | List of test files written |
| `renderFinalSummary` | Mutants analyzed, projected score if stubs added, gap to threshold |
| `renderError` | Error message + stack (when `DEBUG=mutguard`) |
| `renderJson` | `JSON.stringify(CheckResult)` to stdout |
| `renderRetryAttempt` | Dim status line for each verify attempt |
| `renderMutantVerified` | Green checkmark when a mutant is killed |
| `renderMutantSkipped` | Yellow cross when all attempts exhausted |

**JSON output shape** (`--json`):
```ts
{
  report: MutationReport,
  analyses: AnalysisResult[],
  exitCode: 0 | 1
}
```

---

## 16. Demo Project (`demo/`)

A standalone Node.js project with intentionally weak tests:

```
demo/
├── src/
│   ├── calculator.ts       — add, subtract, multiply, isPositive
│   ├── calculator.test.ts  — only tests positive additions
│   ├── validator.ts        — validateEmail, isPositive
│   └── validator.test.ts   — only tests valid emails
├── reports/mutation/
│   └── mutation.json       — pre-generated Stryker report (several survivors)
└── stryker.config.json
```

Run the demo without an API key:
```bash
node bin/mutguard.js check --no-ai -p demo
```

Run with AI analysis (requires `ANTHROPIC_API_KEY`):
```bash
node bin/mutguard.js check -p demo
```

---

## 17. End-to-End Flow (verify + apply path)

```
mutguard check --threshold 90 -p ./my-project
        │
        ├─ detectProject → node-stryker
        ├─ findReportPath → ./my-project/reports/mutation/mutation.json
        ├─ parseStrykerReport → MutationReport { score: 74, survivors: 12, ... }
        ├─ renderScoreBanner → stderr
        │
        ├─ delta = ceil(0.90 * total) - killed = 5
        ├─ selectMutants(12, 5)  → 5 easiest by difficulty score
        │
        └─ for mutant[0] (StringLiteral, Survived):
              ├─ buildContext → source ±15 lines, finds calculator.test.ts
              ├─ attempt 1/5:
              │     ├─ analyzeMutant → Claude streams explanation + stub
              │     ├─ writeTempTest → ./src/mutguard-temp-abc123.test.ts
              │     ├─ runTestFile  → npx jest --testPathPattern mutguard-temp-abc123
              │     ├─ result: PASSED
              │     ├─ applyTestStubs → merges import, appends stub to calculator.test.ts
              │     └─ cleanupTempFile
              │
              └─ for mutant[1] (ConditionalExpression, NoCoverage):
                    ├─ attempt 1/5:
                    │     ├─ analyzeMutant → stub
                    │     ├─ writeTempTest + runTestFile → FAILED (TS compile error)
                    │     └─ retryCtx = { attempt: 1, previousStub, failureOutput }
                    ├─ attempt 2/5:
                    │     ├─ analyzeMutant (with retryCtx) → fixed stub
                    │     ├─ writeTempTest + runTestFile → PASSED
                    │     └─ applyTestStubs → writes to test file
                    └─ renderMutantVerified ✓

        ├─ renderFinalSummary → 2 mutants killed, projected 82%, still 8pp short
        └─ process.exit(1)  (score 74 < threshold 90)
```

---

## 18. Error Catalogue

| Code | Thrown by | Meaning |
|---|---|---|
| `NO_PROJECT_DETECTED` | `project-detector` | No `pom.xml` or `package.json` found |
| `NO_REPORT_FOUND` | `project-detector` | No PIT or Stryker report at expected paths |
| `PARSE_ERROR` | parsers | Malformed or unrecognized report format |
| `NO_API_KEY` | `analyzer` | `ANTHROPIC_API_KEY` not set |
| `AI_API_ERROR` | `analyzer` | Claude API call failed |
| `SOURCE_NOT_FOUND` | `context-builder` | Source file referenced by report does not exist on disk |
| `MUTATION_RUN_FAILED` | runners | Subprocess (mvn / npx stryker) exited non-zero |
| `HOOK_EXISTS` | `hook-installer` | `.git/hooks/pre-push` already exists and `--force` not passed |
| `NOT_A_GIT_REPO` | `hook-installer` | No `.git/` directory in `projectDir` |

Exit codes:

| Code | Meaning |
|---|---|
| `0` | Score ≥ threshold |
| `1` | Score < threshold, or any error |
| `2` | `NO_REPORT_FOUND` |

---

## 19. Environment Variables

| Variable | Required | Description |
|---|---|---|
| `ANTHROPIC_API_KEY` | Yes (unless `--no-ai`) | Anthropic API key |
| `ANTHROPIC_BASE_URL` | No | Override API base URL (e.g. for a proxy or local testing) |
| `DEBUG` | No | Set to `mutguard` to include stack traces in error output |

Variables are loaded from `.env` in the working directory at startup via `dotenv`.

---

## 20. Known Issues & Roadmap

### Known Issues

| Issue | Location | Details |
|---|---|---|
| Auto-apply silent skip | `patch-service.ts` | Symbol resolver sometimes skips valid stubs for `calculate`/`isValid` when an `isPositive` stub has polluted the dedup key set |
| Dirty test files break `mutguard run` | `check.ts` + verifier | If a previous `check` wrote a stub without the needed import, the next `stryker run` fails the TS compile check |
| Changed-files check | `check.ts` | `--changed-only` filters which files Stryker mutates, but `check` still analyzes all survivors from the full report rather than just from changed files |

### Not Yet Built

| Feature | Notes |
|---|---|
| `--fix` mode | Run tests after applying stubs to confirm they kill the mutant; remove stubs that don't pass |
| Interactive mode | Step through mutants one at a time, approve/reject each stub |
| `mutguard init` | Scaffold `stryker.config.json` for new Node projects |
| GitHub Actions formatter | Machine-readable annotations for PR review |
| Vitest native mutation | Waiting on Stryker Vitest support |
| Java cross-file symbol resolution | Auto-apply for Java currently has limited import resolution vs. TS |
| Auto run + fresh report | Currently the user must trigger `mutguard run` manually; no watch mode |
