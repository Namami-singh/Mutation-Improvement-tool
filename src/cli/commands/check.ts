import { resolve, join } from 'path';
import { writeFile, unlink } from 'fs/promises';
import { detectProject, findReportPath } from '../../detector/project-detector.js';
import { parsePitReport } from '../../parser/pit-xml-parser.js';
import { parseStrykerReport } from '../../parser/stryker-json-parser.js';
import { buildContext } from '../../context/context-builder.js';
import { analyzeMutant } from '../../ai/analyzer.js';
import { applyTestStubs } from '../../patch/patch-service.js';
import { writeTempTest, runTestFile, cleanupTempFile } from '../../patch/verifier.js';
import type { TempTestHandle } from '../../patch/verifier.js';
import type { RetryContext, SurvivingMutant } from '../../types.js';
import {
  renderScoreBanner,
  renderMutantHeader,
  renderStreamChunk,
  renderAnalysis,
  renderApplied,
  renderFinalSummary,
  renderError,
  renderJson,
  renderRetryAttempt,
  renderMutantVerified,
  renderMutantSkipped,
} from '../../output/renderer.js';
import { MutguardError, type CheckResult } from '../../types.js';

export interface CheckOptions {
  threshold: number;
  maxMutants?: number;  // if omitted, derived from threshold delta
  ai: boolean;
  json: boolean;
  apply: boolean;
  projectDir: string;
}

const MAX_VERIFY_ATTEMPTS = 5;
const MAX_FAILURE_OUTPUT_CHARS = 2000;

// Mutation types ordered from easiest to kill (low score) to hardest (high score).
const MUTATOR_DIFFICULTY: Record<string, number> = {
  StringLiteral: 1,
  BooleanLiteral: 1,
  BooleanSubstitution: 1,
  ArithmeticOperator: 2,
  UpdateOperator: 2,
  Regex: 2,
  MethodExpression: 3,
  EqualityOperator: 3,
  AssignmentOperator: 3,
  LogicalOperator: 4,
  ConditionalExpression: 5,
  BlockStatement: 5,
  OptionalChaining: 5,
  ObjectLiteral: 6,
  ArrayDeclaration: 6,
};

function mutantDifficultyScore(m: SurvivingMutant): number {
  // NoCoverage: no test even reaches the line — need to write a path-exercising test.
  const coveragePenalty = m.status === 'NoCoverage' ? 6 : 0;

  const typeDifficulty = MUTATOR_DIFFICULTY[m.mutatorName] ?? 4;

  // High coverage that still survived = the assertion gap is subtle (many tests
  // ran but none caught it). Low coverage = gap is simply "nobody tested this path".
  // Low-coverage survivors are easier: just call the function and assert the value.
  // Penalty tiers: 0–5 tests (+0), 6–20 (+1), 21–60 (+2), 61+ (+3).
  const cov = m.coveredByTests.length;
  const coverageComplexity = cov <= 5 ? 0 : cov <= 20 ? 1 : cov <= 60 ? 2 : 3;

  // Short original code = simpler value change, easier to assert.
  const codeLengthPenalty = m.originalCode.length > 40 ? 1 : 0;

  return typeDifficulty + coveragePenalty + coverageComplexity + codeLengthPenalty;
}

function selectMutants(mutants: SurvivingMutant[], max: number): SurvivingMutant[] {
  // Sort all survivors easiest-first then take the cheapest `max`.
  // No per-file cap — the difficulty score already distributes naturally because
  // files with many easy mutations will have low scores only if they are genuinely
  // simple to assert (low coverage, simple mutation type, short code).
  return [...mutants]
    .sort((a, b) => mutantDifficultyScore(a) - mutantDifficultyScore(b))
    .slice(0, max);
}

/**
 * Calculate how many survivors must be killed to reach `threshold` from the
 * current score. Returns 0 if already at or above threshold.
 */
function deltaToThreshold(totalMutants: number, killedMutants: number, threshold: number): number {
  const needed = Math.ceil((threshold / 100) * totalMutants);
  return Math.max(0, needed - killedMutants);
}

export async function runCheck(opts: CheckOptions): Promise<void> {
  const projectDir = resolve(opts.projectDir);

  try {
    const projectType = await detectProject(projectDir);
    const reportPath = await findReportPath(projectDir, projectType);

    const report =
      projectType === 'java-pit'
        ? await parsePitReport(reportPath, projectDir)
        : await parseStrykerReport(reportPath);

    if (!opts.json) {
      renderScoreBanner(report, opts.threshold);
    }

    const analyses: CheckResult['analyses'] = [];

    // How many survivors must be killed to reach the threshold?
    const delta = deltaToThreshold(report.totalMutants, report.killedMutants, opts.threshold);
    // Use explicit --max-mutants cap if provided; otherwise work exactly the delta.
    const workCount = opts.maxMutants !== undefined ? opts.maxMutants : delta;

    if (!opts.json && delta > 0) {
      process.stderr.write(
        `  Target: ${opts.threshold}%   Need to kill: ${delta} more mutant${delta === 1 ? '' : 's'}   Selecting: ${workCount} easiest\n`,
      );
    } else if (!opts.json && delta === 0) {
      process.stderr.write(`  Already at or above ${opts.threshold}% target — running in hardening mode\n`);
    }

    const mutantsToAnalyze = selectMutants(report.survivingMutants, workCount);

    // Temp context file — snapshot of top-level bindings already declared in each
    // target test file. Written before each AI call so the AI can see what's in scope,
    // and deleted after all patching is done.
    const ctxFile = join(projectDir, '.mutguard-ctx.json');
    const ctxData: Record<string, string[]> = {};
    const flushCtx = () => writeFile(ctxFile, JSON.stringify(ctxData, null, 2), 'utf8');
    const removeCtx = () => unlink(ctxFile).catch(() => undefined);

    if (mutantsToAnalyze.length > 0 && opts.ai && opts.apply) {
      // Verify loop: generate → write temp → run → retry or commit
      if (!opts.json) process.stderr.write('\n');

      for (let i = 0; i < mutantsToAnalyze.length; i++) {
        const mutant = mutantsToAnalyze[i];

        if (!opts.json) renderMutantHeader(mutant, i, mutantsToAnalyze.length);

        let ctx;
        try {
          ctx = await buildContext(mutant, projectDir);
        } catch (err) {
          if (!opts.json) {
            const msg = err instanceof Error ? err.message : String(err);
            process.stderr.write(`  [skipped: ${msg}]\n`);
          }
          continue;
        }

        if (ctx.testFilePath && ctx.testFileBindings.length > 0) {
          ctxData[ctx.testFilePath] = ctx.testFileBindings;
          await flushCtx();
        }

        const absTestFile = ctx.testFilePath ? join(projectDir, ctx.testFilePath) : null;

        // No test file found — fall back to plain analysis without verify
        if (!absTestFile) {
          if (!opts.json) process.stderr.write('  WHY IT SURVIVED\n  ');
          const result = await analyzeMutant(ctx, report.totalMutants, {
            onChunk: opts.json ? undefined : renderStreamChunk,
          });
          analyses.push(result);
          if (!opts.json) renderAnalysis(result);
          continue;
        }

        let killed = false;
        let retryCtx: RetryContext | undefined;

        for (let attempt = 1; attempt <= MAX_VERIFY_ATTEMPTS; attempt++) {
          if (!opts.json) renderRetryAttempt(attempt, MAX_VERIFY_ATTEMPTS, mutant.id);

          let result;
          try {
            result = await analyzeMutant(ctx, report.totalMutants, {
              onChunk: opts.json ? undefined : renderStreamChunk,
              retryCtx,
            });
          } catch (err) {
            if (!opts.json) {
              const msg = err instanceof Error ? err.message : String(err);
              process.stderr.write(`  [AI error: ${msg}]\n`);
            }
            break;
          }

          // Only add first attempt to analyses to avoid inflating the summary delta
          if (attempt === 1) analyses.push(result);

          if (!result.testStub) {
            if (!opts.json) process.stderr.write('  [no test stub in response, retrying...]\n');
            retryCtx = {
              attemptNumber: attempt,
              previousStub: retryCtx?.previousStub ?? '',
              failureOutput: 'Your response did not contain a fenced code block with a complete test. You MUST respond with a ### Suggested test section containing a complete, compilable test inside a fenced code block.',
            };
            continue;
          }

          let tempHandle: TempTestHandle | null = null;
          try {
            tempHandle = await writeTempTest(
              result.testStub,
              absTestFile,
              mutant.id,
              ctx.language,
              ctx.testFramework,
            );

            const verify = await runTestFile(
              tempHandle.tempPath,
              projectDir,
              ctx.language,
              ctx.testFramework,
              tempHandle.className,
            );

            if (verify.passed) {
              const enriched = Object.assign(result, { testFilePath: ctx.testFilePath });
              const patchResult = await applyTestStubs([enriched], projectDir);
              if (!opts.json) {
                renderApplied(patchResult.applied.map((f) => f.path));
                renderMutantVerified(mutant.id, attempt);
              }
              killed = true;
              break;
            } else {
              retryCtx = {
                attemptNumber: attempt,
                previousStub: result.testStub,
                failureOutput: verify.output.slice(-MAX_FAILURE_OUTPUT_CHARS),
              };
              if (!opts.json && attempt < MAX_VERIFY_ATTEMPTS) {
                process.stderr.write(
                  `  [attempt ${attempt} failed — retrying with error context...]\n`,
                );
              }
            }
          } catch (err) {
            if (!opts.json) {
              const msg = err instanceof Error ? err.message : String(err);
              process.stderr.write(`  [verifier error: ${msg}]\n`);
            }
            break;
          } finally {
            if (tempHandle) await cleanupTempFile(tempHandle.tempPath);
          }
        }

        if (!killed && !opts.json) {
          renderMutantSkipped(mutant.id, `failed after ${MAX_VERIFY_ATTEMPTS} attempts`);
        }
      }
    } else if (mutantsToAnalyze.length > 0 && opts.ai && !opts.apply) {
      // No-apply path: gather all analyses and display, no file writes
      if (!opts.json) process.stderr.write('\n');

      const contextMap = new Map<string, string | null>();

      for (let i = 0; i < mutantsToAnalyze.length; i++) {
        const mutant = mutantsToAnalyze[i];

        if (!opts.json) {
          renderMutantHeader(mutant, i, mutantsToAnalyze.length);
          process.stderr.write('  WHY IT SURVIVED\n  ');
        }

        let ctx;
        try {
          ctx = await buildContext(mutant, projectDir);
        } catch (err) {
          if (!opts.json) {
            const msg = err instanceof Error ? err.message : String(err);
            process.stderr.write(`  [skipped: ${msg}]\n`);
          }
          continue;
        }

        if (ctx.testFilePath && ctx.testFileBindings.length > 0) {
          ctxData[ctx.testFilePath] = ctx.testFileBindings;
          await flushCtx();
        }

        const result = await analyzeMutant(ctx, report.totalMutants, {
          onChunk: opts.json ? undefined : renderStreamChunk,
        });

        contextMap.set(mutant.id, ctx.testFilePath);
        analyses.push(result);

        if (!opts.json) renderAnalysis(result);
      }
    } else if (mutantsToAnalyze.length > 0 && !opts.ai && !opts.json) {
      for (let i = 0; i < mutantsToAnalyze.length; i++) {
        renderMutantHeader(mutantsToAnalyze[i], i, mutantsToAnalyze.length);
      }
    }

    const exitCode: 0 | 1 = report.score >= opts.threshold ? 0 : 1;
    const checkResult: CheckResult = { report, analyses, exitCode };

    if (opts.json) {
      renderJson(checkResult);
    } else {
      renderFinalSummary(analyses, report, opts.threshold);
    }

    await removeCtx();
    process.exit(exitCode);
  } catch (err) {
    if (!opts.json) {
      renderError(err instanceof Error ? err : new Error(String(err)));
    } else {
      process.stdout.write(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }) + '\n');
    }
    const code = err instanceof MutguardError ? err.code : 'UNKNOWN';
    await unlink(join(resolve(opts.projectDir), '.mutguard-ctx.json')).catch(() => undefined);
    process.exit(code === 'NO_REPORT_FOUND' ? 2 : 1);
  }
}
