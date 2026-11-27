import { describe, it, expect } from 'vitest';
import { buildContext } from '../src/context/context-builder.js';
import { join } from 'path';
import { mkdtemp, writeFile, rm, mkdir } from 'fs/promises';
import { tmpdir } from 'os';
import type { SurvivingMutant } from '../src/types.js';

async function makeTempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'mutguard-ctx-test-'));
}

const makeMutant = (file: string, line: number): SurvivingMutant => ({
  id: '1',
  file,
  location: { startLine: line, endLine: line },
  mutatorName: 'ConditionalExpression',
  originalCode: 'x > 0',
  mutatedCode: 'true',
  status: 'Survived',
  coveredByTests: [],
});

describe('buildContext', () => {
  it('reads source snippet around mutation line', async () => {
    const dir = await makeTempDir();
    try {
      const src = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
      await writeFile(join(dir, 'src.ts'), src, 'utf8');

      const mutant = makeMutant('src.ts', 15);
      const ctx = await buildContext(mutant, dir);

      expect(ctx.sourceSnippet).toContain('15: line 15');
      expect(ctx.sourceSnippet).toContain('1: line 1');
      expect(ctx.language).toBe('typescript');
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it('detects jest from package.json devDependencies', async () => {
    const dir = await makeTempDir();
    try {
      const pkg = JSON.stringify({ devDependencies: { jest: '^29.0.0' } });
      await writeFile(join(dir, 'package.json'), pkg, 'utf8');
      await writeFile(join(dir, 'src.ts'), 'const x = 1;\n', 'utf8');

      const mutant = makeMutant('src.ts', 1);
      const ctx = await buildContext(mutant, dir);

      expect(ctx.testFramework).toBe('jest');
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it('finds adjacent test file', async () => {
    const dir = await makeTempDir();
    try {
      await mkdir(join(dir, 'src'), { recursive: true });
      await writeFile(join(dir, 'src', 'calc.ts'), 'export const add = (a: number, b: number) => a + b;\n', 'utf8');
      await writeFile(join(dir, 'src', 'calc.test.ts'), "it('adds', () => {});\n", 'utf8');

      const mutant = makeMutant('src/calc.ts', 1);
      const ctx = await buildContext(mutant, dir);

      expect(ctx.testFilePath).toContain('calc.test.ts');
      expect(ctx.testFileContent).toContain("it('adds'");
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it('returns null testFilePath when no test file found', async () => {
    const dir = await makeTempDir();
    try {
      await writeFile(join(dir, 'util.js'), 'module.exports = {};\n', 'utf8');
      const mutant = makeMutant('util.js', 1);
      const ctx = await buildContext(mutant, dir);
      expect(ctx.testFilePath).toBeNull();
      expect(ctx.testFileContent).toBeNull();
      expect(ctx.language).toBe('javascript');
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});
