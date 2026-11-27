import { writeFile, access } from 'fs/promises';
import { join } from 'path';
import { chmod } from 'fs/promises';
import { MutguardError } from '../types.js';

interface HookOptions {
  threshold: number;
  noAi: boolean;
  force: boolean;
  projectDir: string;
}

function buildHookContent(threshold: number, noAi: boolean): string {
  const noAiFlag = noAi ? ' --no-ai' : '';
  return `#!/usr/bin/env bash
# Written by mutguard install-hook
# Remove or edit this file to change/disable the mutation gate.
set -euo pipefail

echo ""
echo "mutguard: checking mutation score before push..."
echo ""

if command -v mutguard &>/dev/null; then
  MUTGUARD="mutguard"
else
  MUTGUARD="npx --yes mutguard@latest"
fi

$MUTGUARD check --threshold ${threshold}${noAiFlag}
EXIT=$?

if [ $EXIT -ne 0 ]; then
  echo ""
  echo "Push blocked: mutation score below ${threshold}% threshold."
  echo "Fix the gaps above or bypass with: git push --no-verify"
  echo ""
  exit 1
fi

exit 0
`;
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

export async function installHook(opts: HookOptions): Promise<void> {
  const gitDir = join(opts.projectDir, '.git');
  if (!(await fileExists(gitDir))) {
    throw new MutguardError(
      `No .git directory found in ${opts.projectDir}. Is this a git repository?`,
      'NOT_A_GIT_REPO'
    );
  }

  const hooksDir = join(gitDir, 'hooks');
  const hookPath = join(hooksDir, 'pre-push');

  if (!opts.force && (await fileExists(hookPath))) {
    throw new MutguardError(
      `A pre-push hook already exists at ${hookPath}.\nUse --force to overwrite it.`,
      'HOOK_EXISTS'
    );
  }

  const content = buildHookContent(opts.threshold, opts.noAi);
  await writeFile(hookPath, content, 'utf8');
  await chmod(hookPath, 0o755);

  console.error(`\n  ✓ Installed pre-push hook at ${hookPath}`);
  console.error(`  Threshold: ${opts.threshold}%   AI analysis: ${opts.noAi ? 'disabled' : 'enabled'}`);
  console.error(`\n  To bypass once: git push --no-verify`);
  console.error(`  To remove:      rm ${hookPath}\n`);
}
