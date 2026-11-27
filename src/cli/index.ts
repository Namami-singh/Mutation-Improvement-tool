import { config } from 'dotenv';
import { Command } from 'commander';
import { runCheck } from './commands/check.js';
import { runMutations } from './commands/run.js';
import { runInstallHook } from './commands/install-hook.js';

config(); // load .env from cwd if present

const program = new Command();

program
  .name('mutguard')
  .description('Maintain mutation testing scores with AI-powered analysis and test generation')
  .version('0.1.0');

program
  .command('check')
  .description('Analyze most recent mutation report with AI and show surviving mutants')
  .option('-t, --threshold <n>', 'minimum passing mutation score (0–100)', '95')
  .option('--max-mutants <n>', 'hard cap on mutants to analyze (default: auto from threshold delta)', '')
  .option('--no-ai', 'show surviving mutants without AI analysis')
  .option('--no-apply', 'print suggested test stubs without writing them to files')
  .option('--json', 'output machine-readable JSON to stdout')
  .option('-p, --project-dir <dir>', 'project root directory', process.cwd())
  .action(async (opts: Record<string, string | boolean>) => {
    const threshold = parseInt(String(opts['threshold']), 10);
    if (isNaN(threshold) || threshold < 0 || threshold > 100) {
      process.stderr.write('Error: --threshold must be a number between 0 and 100\n');
      process.exit(1);
    }
    const maxMutantsRaw = String(opts['maxMutants'] ?? '');
    await runCheck({
      threshold,
      maxMutants: maxMutantsRaw ? parseInt(maxMutantsRaw, 10) : undefined,
      ai: opts['ai'] !== false,
      json: Boolean(opts['json']),
      apply: opts['apply'] !== false,
      projectDir: String(opts['projectDir']),
    });
  });

program
  .command('run')
  .description('Run mutation tests then analyze results with AI')
  .option('-t, --threshold <n>', 'minimum passing mutation score (0–100)', '98')
  .option('--max-mutants <n>', 'hard cap on mutants to analyze (default: auto from threshold delta)', '')
  .option('--no-ai', 'skip AI analysis')
  .option('--json', 'output machine-readable JSON to stdout')
  .option('--changed-only', 'only mutate files changed vs origin/main (Stryker only)')
  .option('--timeout <ms>', 'mutation run timeout in milliseconds', '300000')
  .option('-p, --project-dir <dir>', 'project root directory', process.cwd())
  .action(async (opts: Record<string, string | boolean>) => {
    const threshold = parseInt(String(opts['threshold']), 10);
    if (isNaN(threshold) || threshold < 0 || threshold > 100) {
      process.stderr.write('Error: --threshold must be a number between 0 and 100\n');
      process.exit(1);
    }
    const maxMutantsRaw = String(opts['maxMutants'] ?? '');
    await runMutations({
      threshold,
      maxMutants: maxMutantsRaw ? parseInt(maxMutantsRaw, 10) : undefined,
      ai: opts['ai'] !== false,
      json: Boolean(opts['json']),
      apply: false,
      changedOnly: Boolean(opts['changedOnly']),
      timeout: parseInt(String(opts['timeout']), 10),
      projectDir: String(opts['projectDir']),
    });
  });

program
  .command('install-hook')
  .description('Install a pre-push git hook that gates on mutation score')
  .option('--threshold <n>', 'mutation score threshold baked into the hook', '95')
  .option('--no-ai', 'hook checks score only, no AI analysis (faster)')
  .option('--force', 'overwrite an existing pre-push hook')
  .option('-p, --project-dir <dir>', 'project root directory', process.cwd())
  .action(async (opts: Record<string, string | boolean>) => {
    await runInstallHook({
      threshold: parseInt(String(opts['threshold']), 10),
      noAi: opts['ai'] === false,
      force: Boolean(opts['force']),
      projectDir: String(opts['projectDir']),
    });
  });

program.parse(process.argv);
