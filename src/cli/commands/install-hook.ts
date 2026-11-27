import { resolve } from 'path';
import { installHook } from '../../hook/hook-installer.js';
import { renderError } from '../../output/renderer.js';

export interface InstallHookOptions {
  threshold: number;
  noAi: boolean;
  force: boolean;
  projectDir: string;
}

export async function runInstallHook(opts: InstallHookOptions): Promise<void> {
  const projectDir = resolve(opts.projectDir);
  try {
    await installHook({
      threshold: opts.threshold,
      noAi: opts.noAi,
      force: opts.force,
      projectDir,
    });
  } catch (err) {
    renderError(err instanceof Error ? err : new Error(String(err)));
    process.exit(1);
  }
}
