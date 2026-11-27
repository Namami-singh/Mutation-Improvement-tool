import { readFile, access } from 'fs/promises';
import { join, dirname, basename, extname, relative, isAbsolute } from 'path';
import { glob } from 'glob';
import { MutguardError, type MutantContext, type SurvivingMutant, type Language, type TestFramework } from '../types.js';

const SNIPPET_RADIUS = 15;
const MAX_SNIPPET_LINES = 80;
const MAX_TEST_FILE_LINES = 300;

function detectLanguage(file: string): Language {
  const ext = extname(file).toLowerCase();
  if (ext === '.java') return 'java';
  if (ext === '.ts' || ext === '.tsx') return 'typescript';
  return 'javascript';
}

async function readLines(filePath: string, from: number, to: number): Promise<string> {
  const content = await readFile(filePath, 'utf8');
  const lines = content.split('\n');
  const start = Math.max(0, from - 1);
  const end = Math.min(lines.length, to);
  return lines
    .slice(start, end)
    .map((line, i) => `${start + i + 1}: ${line}`)
    .join('\n');
}

async function readFileLines(filePath: string, maxLines: number): Promise<string> {
  const content = await readFile(filePath, 'utf8');
  const lines = content.split('\n');
  return lines.slice(0, maxLines).join('\n');
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function detectTestFramework(projectDir: string, language: Language): Promise<TestFramework> {
  if (language === 'java') {
    const pomPath = join(projectDir, 'pom.xml');
    if (await fileExists(pomPath)) {
      const pom = await readFile(pomPath, 'utf8');
      if (pom.includes('junit-jupiter') || pom.includes('junit:junit:5')) return 'junit5';
    }
    return 'junit5';
  }

  const pkgPath = join(projectDir, 'package.json');
  if (await fileExists(pkgPath)) {
    const pkg = JSON.parse(await readFile(pkgPath, 'utf8')) as Record<string, unknown>;
    const deps = {
      ...(pkg['dependencies'] as Record<string, string> | undefined),
      ...(pkg['devDependencies'] as Record<string, string> | undefined),
    };
    if ('vitest' in deps) return 'vitest';
    if ('jest' in deps || '@jest/core' in deps) return 'jest';
    if ('mocha' in deps) return 'mocha';
  }
  return 'unknown';
}

async function findTestFile(sourceFile: string, projectDir: string, language: Language): Promise<string | null> {
  const absSource = join(projectDir, sourceFile);

  if (language === 'java') {
    const mainMarker = 'src/main/java/';
    const idx = sourceFile.indexOf(mainMarker);
    if (idx !== -1) {
      // Preserve the module prefix (e.g. "srv/") before src/main/java/
      const modulePrefix = sourceFile.slice(0, idx);
      const relative = sourceFile.slice(idx + mainMarker.length);
      const testBase = join(projectDir, modulePrefix, 'src/test/java', relative);
      const stem = testBase.replace(/\.java$/, '');
      for (const suffix of ['Test.java', 'Tests.java', 'Spec.java']) {
        const candidate = stem + suffix;
        if (await fileExists(candidate)) return candidate;
        const dirCandidate = join(dirname(testBase), basename(stem) + suffix);
        if (await fileExists(dirCandidate)) return dirCandidate;
      }
      // Glob fallback: find any test file whose name contains the source class name
      const className = basename(stem);
      const testMatches = await glob(`${modulePrefix}src/test/java/**/*${className}*.java`, {
        cwd: projectDir,
        absolute: true,
        ignore: ['**/node_modules/**'],
      });
      if (testMatches.length > 0) return testMatches[0];
    }
    return null;
  }

  const dir = dirname(absSource);
  const stem = basename(absSource, extname(absSource));
  const exts = language === 'typescript' ? ['.test.ts', '.spec.ts', '.test.js', '.spec.js'] : ['.test.js', '.spec.js', '.test.ts', '.spec.ts'];
  for (const ext of exts) {
    const candidate = join(dir, stem + ext);
    if (await fileExists(candidate)) return candidate;
    const subdir = join(dir, '__tests__', stem + ext);
    if (await fileExists(subdir)) return subdir;
  }

  // Fallback: many projects keep tests in a separate tree (e.g. `test/units/**`)
  // rather than beside the source. Search the whole project for a test file
  // whose name matches the source stem, preferring ones under a test directory.
  const matches = await glob(`**/${stem}.{test,spec}.{js,ts,tsx,jsx}`, {
    cwd: projectDir,
    absolute: true,
    ignore: ['**/node_modules/**', '**/dist/**', '**/build/**'],
  });
  if (matches.length > 0) {
    const underTestDir = matches.find((m) =>
      /(^|\/)(tests?|__tests__|spec)(\/)/i.test(m.slice(projectDir.length)),
    );
    return underTestDir ?? matches[0];
  }

  return null;
}

export async function buildContext(mutant: SurvivingMutant, projectDir: string): Promise<MutantContext> {
  const language = detectLanguage(mutant.file);
  const testFramework = await detectTestFramework(projectDir, language);

  const absSource = mutant.file.startsWith('/') ? mutant.file : join(projectDir, mutant.file);

  if (!(await fileExists(absSource))) {
    throw new MutguardError(`Source file not found: ${absSource}`, 'SOURCE_NOT_FOUND');
  }

  const from = Math.max(1, mutant.location.startLine - SNIPPET_RADIUS);
  const to = mutant.location.endLine + SNIPPET_RADIUS;
  const cappedTo = Math.min(to, from + MAX_SNIPPET_LINES - 1);
  const sourceSnippet = await readLines(absSource, from, cappedTo);

  const testFilePath = await findTestFile(mutant.file, projectDir, language);
  let testFileContent: string | null = null;
  let testFileBindings: string[] = [];
  if (testFilePath) {
    const raw = await readFile(testFilePath, 'utf8');
    testFileContent = raw.split('\n').slice(0, MAX_TEST_FILE_LINES).join('\n');
    // Collect top-level bound names (CJS require or ESM import) so the AI can
    // avoid re-declaring them in generated stubs.
    const firstBlock = raw.search(/^\s*(?:describe|it|test)\s*\(/m);
    const header = firstBlock === -1 ? raw : raw.slice(0, firstBlock);
    const esmNames = [...header.matchAll(/import\s*\{([^}]+)\}\s*from/g)]
      .flatMap((m) => m[1].split(',').map((s) => s.trim()).filter(Boolean));
    const esmDefault = [...header.matchAll(/import\s+(\w+)\s+from/g)].map((m) => m[1]);
    const cjsNamed = [...header.matchAll(/^const\s+\{([^}]+)\}\s*=\s*require\s*\(/gm)]
      .flatMap((m) => m[1].split(',').map((s) => s.trim().replace(/\s*:.+/, '')).filter(Boolean));
    const cjsBare = [...header.matchAll(/^const\s+(\w+)\s*=\s*require\s*\(/gm)].map((m) => m[1]);
    testFileBindings = [...new Set([...esmNames, ...esmDefault, ...cjsNamed, ...cjsBare])];
  }

  return {
    mutant,
    sourceSnippet,
    testFileContent,
    testFilePath: testFilePath
      ? (isAbsolute(testFilePath) ? relative(projectDir, testFilePath) : testFilePath)
      : null,
    testFileBindings,
    language,
    testFramework,
  };
}
