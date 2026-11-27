import { resolve } from 'path';
import { detectProject } from '../../detector/project-detector.js';
import { runPit } from '../../runner/pit-runner.js';
import { runStryker } from '../../runner/stryker-runner.js';
import { renderError } from '../../output/renderer.js';
import { runCheck, type CheckOptions } from './check.js';

export interface RunCommandOptions extends CheckOptions {
  changedOnly: boolean;
  timeout: number;
}

export async function runMutations(opts: RunCommandOptions): Promise<void> {
  const projectDir = resolve(opts.projectDir);

  try {
    const projectType = await detectProject(projectDir);

    if (projectType === 'java-pit') {
      await runPit({ projectDir, changedFilesOnly: false, timeout: opts.timeout });
    } else {
      await runStryker({ projectDir, changedFilesOnly: opts.changedOnly, timeout: opts.timeout });
    }
  } catch (err) {
    renderError(err instanceof Error ? err : new Error(String(err)));
    process.exit(1);
  }

  await runCheck(opts);
}
