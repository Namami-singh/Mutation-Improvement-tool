import { existsSync } from 'fs';
import { join } from 'path';
import { glob } from 'glob';
import { stat } from 'fs/promises';
import { MutguardError, type ProjectType } from '../types.js';

export async function detectProject(dir: string): Promise<ProjectType> {
  if (existsSync(join(dir, 'pom.xml'))) return 'java-pit';
  if (existsSync(join(dir, 'package.json'))) return 'node-stryker';
  throw new MutguardError(
    'Could not detect project type. Expected pom.xml (Java/PIT) or package.json (Node/Stryker).',
    'NO_PROJECT_DETECTED'
  );
}

export async function findReportPath(dir: string, projectType: ProjectType): Promise<string> {
  if (projectType === 'java-pit') {
    const matches = await glob('**/target/pit-reports/**/mutations.xml', { cwd: dir, absolute: true });
    if (matches.length === 0) {
      throw new MutguardError(
        'No PIT mutation report found at **/target/pit-reports/**/mutations.xml\nRun: mvn org.pitest:pitest-maven:mutationCoverage',
        'NO_REPORT_FOUND'
      );
    }
    const withMtime = await Promise.all(
      matches.map(async (f) => ({ f, mtime: (await stat(f)).mtimeMs }))
    );
    return withMtime.sort((a, b) => b.mtime - a.mtime)[0].f;
  }

  const candidates = [
    'reports/mutation/mutation.json',
    'reports/mutation/report.json',
  ];
  for (const c of candidates) {
    const full = join(dir, c);
    if (existsSync(full)) return full;
  }

  const tmpMatches = await glob('stryker-tmp/**/reports/mutation.json', { cwd: dir, absolute: true });
  if (tmpMatches.length > 0) {
    const withMtime = await Promise.all(
      tmpMatches.map(async (f) => ({ f, mtime: (await stat(f)).mtimeMs }))
    );
    return withMtime.sort((a, b) => b.mtime - a.mtime)[0].f;
  }

  throw new MutguardError(
    'No Stryker mutation report found.\nExpected: reports/mutation/mutation.json\nRun: npx stryker run',
    'NO_REPORT_FOUND'
  );
}
