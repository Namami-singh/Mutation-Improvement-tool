import { execa } from 'execa';
import { writeFile, unlink } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { MutguardError, type RunOptions } from '../types.js';

async function getChangedFiles(projectDir: string): Promise<string[]> {
  try {
    const result = await execa('git', ['diff', '--name-only', 'origin/main...HEAD'], {
      cwd: projectDir,
    });
    return result.stdout
      .split('\n')
      .filter((f) => f.match(/\.(ts|js|tsx|jsx|mjs|cjs)$/))
      .filter(Boolean);
  } catch {
    return [];
  }
}

export async function runStryker(opts: RunOptions): Promise<void> {
  console.error('Running Stryker mutation tests (this may take a while)...\n');

  const args = ['stryker', 'run'];
  let tempConfig: string | null = null;

  if (opts.changedFilesOnly) {
    const changed = await getChangedFiles(opts.projectDir);
    if (changed.length > 0) {
      const config = `export default {
  mutate: ${JSON.stringify(changed)},
  reporters: ['json', 'clear-text'],
};
`;
      tempConfig = join(tmpdir(), `mutguard-stryker-${Date.now()}.config.mjs`);
      await writeFile(tempConfig, config, 'utf8');
      args.push('--config', tempConfig);
    }
  }

  try {
    await execa('npx', args, {
      cwd: opts.projectDir,
      stdio: 'inherit',
      timeout: opts.timeout,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new MutguardError(`Stryker mutation run failed: ${msg}`, 'MUTATION_RUN_FAILED');
  } finally {
    if (tempConfig) {
      await unlink(tempConfig).catch(() => undefined);
    }
  }
}
