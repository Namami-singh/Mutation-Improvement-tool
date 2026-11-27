import { writeFile, unlink, access, readFile } from 'fs/promises';
import { join, dirname, basename, extname, relative } from 'path';
import { execa } from 'execa';
import type { Language, TestFramework, VerifyResult } from '../types.js';

export interface TempTestHandle {
  tempPath: string;
  className?: string;
}

function sanitizeId(mutantId: string): string {
  return mutantId.replace(/[^a-zA-Z0-9_]/g, '_');
}

function deriveJavaPackage(testFilePath: string): string | null {
  const marker = 'src/test/java/';
  const idx = testFilePath.indexOf(marker);
  if (idx === -1) return null;
  const rel = testFilePath.slice(idx + marker.length);
  const dir = dirname(rel);
  return dir === '.' ? null : dir.replace(/\//g, '.');
}

function extractJavaImports(stub: string): string[] {
  return [...stub.matchAll(/^\s*import\s+[^;]+;/gm)].map((m) => m[0].trim());
}

function extractJavaMethodBody(stub: string): string {
  let body = stub.replace(/^\s*import\s+[^;]+;\s*$/gm, '').trim();
  const classMatch = body.match(/class\s+\w+[^{]*\{([\s\S]*)\}\s*$/);
  if (classMatch) body = classMatch[1].trim();
  return body;
}

async function fileExists(p: string): Promise<boolean> {
  try { await access(p); return true; } catch { return false; }
}

export async function writeTempTest(
  stub: string,
  targetTestFile: string,
  mutantId: string,
  language: Language,
  testFramework: TestFramework,
): Promise<TempTestHandle> {
  const dir = dirname(targetTestFile);
  const sanitized = sanitizeId(mutantId);

  if (language === 'java') {
    const className = `MutguardTemp_${sanitized}`;
    const tempPath = join(dir, `${className}.java`);

    const pkg = deriveJavaPackage(targetTestFile);
    const stubImports = extractJavaImports(stub);
    const methodBody = extractJavaMethodBody(stub);

    const baseImports = [
      'import org.junit.jupiter.api.Test;',
      'import static org.junit.jupiter.api.Assertions.*;',
    ];
    const allImports = [
      ...baseImports,
      ...stubImports.filter((i) => !baseImports.some((b) => b === i)),
    ];

    const lines: string[] = [];
    if (pkg) lines.push(`package ${pkg};`, '');
    lines.push(...allImports, '');
    lines.push(`public class ${className} {`, '');
    for (const line of methodBody.split('\n')) {
      lines.push(line.trim() ? `    ${line}` : line);
    }
    lines.push('}', '');

    await writeFile(tempPath, lines.join('\n'), 'utf8');
    process.stderr.write(`[verifier] CREATED  ${tempPath}  (${new Date().toISOString()})\n`);
    return { tempPath, className };
  }

  // JS / TS — prepend the full existing test file content so the stub can reference
  // its top-level bindings (sinon, assert, require'd modules, etc.) without re-declaring them.
  const ext = language === 'typescript' ? '.test.ts' : '.test.js';
  const tempPath = join(dir, `mutguard-temp-${sanitized}${ext}`);
  let existing = '';
  try { existing = await readFile(targetTestFile, 'utf8'); } catch { /* file doesn't exist yet */ }
  const header = existing
    ? `${existing.trimEnd()}\n\n// mutguard temp stub — auto-generated, will be deleted\n`
    : `// mutguard temp test — auto-generated, will be deleted\n`;
  const content = `${header}${stub}\n`;
  await writeFile(tempPath, content, 'utf8');
  process.stderr.write(`[verifier] CREATED  ${tempPath}  (${new Date().toISOString()})\n`);
  return { tempPath };
}

async function findMavenModule(filePath: string, projectDir: string): Promise<string> {
  let dir = dirname(filePath);
  while (dir.length >= projectDir.length && dir !== dirname(dir)) {
    if (dir === projectDir) break;
    if (await fileExists(join(dir, 'pom.xml'))) {
      return relative(projectDir, dir) || '.';
    }
    dir = dirname(dir);
  }
  return '.';
}

export async function runTestFile(
  tempPath: string,
  projectDir: string,
  language: Language,
  testFramework: TestFramework,
  className?: string,
): Promise<VerifyResult> {
  try {
    if (language === 'java') {
      const moduleRelPath = await findMavenModule(tempPath, projectDir);
      const testName = className ?? basename(tempPath, '.java');
      const args = ['test', '-pl', moduleRelPath, `-Dtest=${testName}`, '-q', '-fae'];
      process.stderr.write(`[verifier] RUNNING   mvn ${args.join(' ')}  (${new Date().toISOString()})\n`);
      const result = await execa('mvn', args, { cwd: projectDir, reject: false, all: true });
      process.stderr.write(`[verifier] RESULT    exitCode=${result.exitCode} passed=${result.exitCode === 0}  (${new Date().toISOString()})\n`);
      return { passed: result.exitCode === 0, output: result.all ?? '' };
    }

    const filename = basename(tempPath);

    if (testFramework === 'jest') {
      const result = await execa(
        'npx',
        ['jest', '--testPathPattern', filename, '--no-coverage', '--forceExit'],
        { cwd: projectDir, reject: false, all: true },
      );
      return { passed: result.exitCode === 0, output: result.all ?? '' };
    }

    if (testFramework === 'vitest') {
      const result = await execa(
        'npx',
        ['vitest', 'run', tempPath, '--reporter=verbose'],
        { cwd: projectDir, reject: false, all: true },
      );
      return { passed: result.exitCode === 0, output: result.all ?? '' };
    }

    if (testFramework === 'mocha') {
      const result = await execa(
        'npx',
        ['mocha', tempPath],
        { cwd: projectDir, reject: false, all: true },
      );
      return { passed: result.exitCode === 0, output: result.all ?? '' };
    }

    return { passed: false, output: 'Unknown test framework — cannot run test' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { passed: false, output: `Test runner error: ${msg}` };
  }
}

export async function cleanupTempFile(tempPath: string): Promise<void> {
  await unlink(tempPath).catch(() => undefined);
  process.stderr.write(`[verifier] DELETED   ${tempPath}  (${new Date().toISOString()})\n`);
}
