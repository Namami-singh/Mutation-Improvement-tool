import chalk from 'chalk';
import { type MutationReport, type AnalysisResult, type SurvivingMutant, type CheckResult } from '../types.js';

const DIVIDER = chalk.dim('─'.repeat(60));
const BOX_WIDTH = 58;

function boxed(content: string): string {
  const lines = content.split('\n');
  const top = '┌' + '─'.repeat(BOX_WIDTH) + '┐';
  const bottom = '└' + '─'.repeat(BOX_WIDTH) + '┘';
  const body = lines.map((l) => {
    const trimmed = l.slice(0, BOX_WIDTH - 2);
    const pad = ' '.repeat(Math.max(0, BOX_WIDTH - 2 - trimmed.length));
    return `│ ${trimmed}${pad} │`;
  });
  return [top, ...body, bottom].join('\n');
}

export function renderScoreBanner(report: MutationReport, threshold: number): void {
  const { score, totalMutants, killedMutants, survivingMutants } = report;
  const passing = score >= threshold;
  const scoreColor = passing ? chalk.green : chalk.red;
  const statusLabel = passing ? chalk.green.bold('PASS') : chalk.red.bold('FAIL');

  console.error('');
  console.error(chalk.bold('  mutguard') + chalk.dim(' — Mutation Analysis'));
  console.error(DIVIDER);
  console.error(`  Score:     ${scoreColor.bold(`${score}%`)}   Threshold: ${threshold}%   Status: ${statusLabel}`);
  console.error(`  Survived:  ${chalk.yellow(survivingMutants.length)}   Killed: ${chalk.green(killedMutants)}   Total: ${totalMutants}`);
  console.error(DIVIDER);
  console.error('');
}

export function renderMutantHeader(mutant: SurvivingMutant, index: number, total: number): void {
  console.error(chalk.bold(`\n─── Mutant ${index + 1} / ${total} `) + DIVIDER.slice(16));
  console.error(`  ${chalk.cyan('File:')}  ${mutant.file}`);
  console.error(`  ${chalk.cyan('Line:')}  ${mutant.location.startLine}`);
  console.error(`  ${chalk.cyan('Type:')}  ${chalk.yellow(mutant.mutatorName)}`);
  if (mutant.originalCode && mutant.mutatedCode) {
    console.error(`  ${chalk.cyan('Code:')}  ${mutant.originalCode}  →  ${chalk.red(mutant.mutatedCode)}`);
  }
  if (mutant.coveredByTests.length > 0) {
    console.error(`  ${chalk.cyan('Tests:')} ${chalk.dim(mutant.coveredByTests.slice(0, 3).join(', '))}`);
  }
  if (mutant.status === 'NoCoverage') {
    console.error(`  ${chalk.red.dim('⚠  No test reached this line')}`);
  }
  console.error('');
}

export function renderStreamChunk(chunk: string): void {
  process.stderr.write(chunk);
}

export function renderAnalysis(result: AnalysisResult): void {
  console.error('');
  if (result.testStub) {
    console.error(chalk.bold('  SUGGESTED TEST'));
    console.error(boxed(result.testStub));
  }
  if (result.estimatedScoreDelta > 0) {
    console.error(chalk.dim(`\n  Estimated score impact: +${result.estimatedScoreDelta}pp`));
  }
}

export function renderApplied(files: string[]): void {
  if (files.length === 0) return;
  console.error('\n' + chalk.bold('  APPLIED'));
  for (const f of files) {
    console.error(`  ${chalk.green('✔')} ${f}`);
  }
}

export function renderFinalSummary(results: AnalysisResult[], report: MutationReport, threshold: number): void {
  console.error('\n' + DIVIDER);
  console.error(chalk.bold('  Summary'));
  console.error(DIVIDER);

  if (results.length === 0) {
    if (report.survivingMutants.length === 0) {
      console.error(chalk.green('  All mutants killed! Perfect mutation score.'));
    } else {
      console.error(`  ${report.survivingMutants.length} surviving mutants found. Run without --no-ai for suggestions.`);
    }
  } else {
    const totalDelta = results.reduce((sum, r) => sum + r.estimatedScoreDelta, 0);
    const estimatedScore = Math.min(100, report.score + Math.round(totalDelta));
    const wouldPass = estimatedScore >= threshold;

    console.error(`  Analyzed ${results.length} surviving mutant${results.length !== 1 ? 's' : ''}`);
    if (totalDelta > 0) {
      console.error(`  If all suggested tests are added: ${chalk.bold(`${estimatedScore}%`)} (+${Math.round(totalDelta)}pp)`);
      if (wouldPass) {
        console.error(chalk.green(`  That would PASS the ${threshold}% threshold.`));
      } else {
        console.error(chalk.yellow(`  Still ${estimatedScore < threshold ? threshold - estimatedScore : 0}pp short of the ${threshold}% threshold.`));
      }
    }
    console.error(chalk.dim('\n  Test stubs have been written to their respective test files.'));
    console.error(chalk.dim(`  Re-run: mutguard check`));
  }

  console.error(DIVIDER + '\n');
}

export function renderError(err: Error): void {
  console.error('\n' + chalk.red.bold('  Error: ') + err.message);
  if (process.env['DEBUG']?.includes('mutguard')) {
    console.error(err.stack);
  }
}

export function renderJson(result: CheckResult): void {
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

export function renderNoReportHint(projectType: string): void {
  const cmd = projectType === 'java-pit'
    ? 'mvn org.pitest:pitest-maven:mutationCoverage'
    : 'npx stryker run';
  console.error(chalk.yellow(`  No mutation report found. Run: ${chalk.bold(cmd)}`));
  console.error(chalk.yellow(`  Or run: mutguard run`));
}

export function renderRetryAttempt(attempt: number, maxAttempts: number, mutantId: string): void {
  process.stderr.write(chalk.dim(`\n  [attempt ${attempt}/${maxAttempts}] Verifying mutant ${mutantId}...\n`));
}

export function renderMutantVerified(mutantId: string, attempt: number): void {
  console.error(`  ${chalk.green('✓')} Mutant ${chalk.dim(mutantId)} killed (test passed on attempt ${attempt})`);
}

export function renderMutantSkipped(mutantId: string, reason: string): void {
  console.error(`  ${chalk.yellow('✗')} Mutant ${chalk.dim(mutantId)} skipped — ${reason}`);
}
