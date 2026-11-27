import { execa } from 'execa';
import { MutguardError, type RunOptions } from '../types.js';

export async function runPit(opts: RunOptions): Promise<void> {
  console.error('Running PIT mutation tests (this may take a while)...\n');

  try {
    await execa(
      'mvn',
      ['org.pitest:pitest-maven:mutationCoverage', '-DtimeoutFactor=1.5'],
      {
        cwd: opts.projectDir,
        stdio: 'inherit',
        timeout: opts.timeout,
      }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new MutguardError(`PIT mutation run failed: ${msg}`, 'MUTATION_RUN_FAILED');
  }
}
