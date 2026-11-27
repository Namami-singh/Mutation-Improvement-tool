import { join, dirname, extname } from 'path';
import { readFile, writeFile, mkdir } from 'fs/promises';
import type { AnalysisResult, Language } from '../types.js';

/**
 * A single analysis result enriched with the resolved test file path that the
 * context builder discovered. `check.ts` attaches this before handing the
 * analyses to the patch service.
 */
export type EnrichedAnalysis = AnalysisResult & { testFilePath?: string | null };

export interface AppliedFile {
  /** Path relative to the project directory. */
  path: string;
  /** True when the file did not exist before and was created. */
  created: boolean;
  /** Number of test blocks / methods inserted. */
  blocksAdded: number;
  /** Number of import statements merged in. */
  importsAdded: number;
}

export interface SkippedStub {
  mutantId: string;
  reason: string;
}

export interface PatchResult {
  applied: AppliedFile[];
  skipped: SkippedStub[];
}

const MARKER = 'mutguard: auto-generated stubs';

function detectLanguage(file: string): Language {
  const ext = extname(file).toLowerCase();
  if (ext === '.java') return 'java';
  if (ext === '.ts' || ext === '.tsx') return 'typescript';
  return 'javascript';
}

/** Turn a possibly-relative path into an absolute one under `projectDir`. */
function absolute(p: string, projectDir: string): string {
  return p.startsWith('/') ? p : join(projectDir, p);
}

/**
 * Work out the perfect test file for a given analysis result. Prefers the test
 * file discovered by the context builder; otherwise derives a conventional
 * sibling test path from the source file.
 */
function resolveTargetFile(result: EnrichedAnalysis, projectDir: string): string | null {
  if (!result.mutant.file) return null;

  if (result.testFilePath) {
    return absolute(result.testFilePath, projectDir);
  }

  const absSource = absolute(result.mutant.file, projectDir);
  const language = detectLanguage(absSource);
  const stem = absSource.replace(/\.(tsx?|jsx?|java)$/, '');
  const suffix = language === 'java' ? 'Test.java' : language === 'typescript' ? '.test.ts' : '.test.js';
  return stem + suffix;
}

function isEsmFile(content: string): boolean {
  return /^\s*import\s+/m.test(content);
}

interface ParsedEsmImports {
  symbols: Set<string>;
  bySource: Map<string, Set<string>>;
}

function parseEsmImports(content: string): ParsedEsmImports {
  const symbols = new Set<string>();
  const bySource = new Map<string, Set<string>>();
  for (const m of content.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    const src = m[2];
    const syms = m[1].split(',').map((s) => s.trim()).filter(Boolean);
    if (!bySource.has(src)) bySource.set(src, new Set());
    for (const s of syms) {
      bySource.get(src)!.add(s);
      symbols.add(s);
    }
  }
  return { symbols, bySource };
}

/**
 * Collect every top-level `const X = require(...)` or `const { X, Y } = require(...)`
 * binding name declared in a CJS file so we can avoid re-declaring them in stubs.
 */
function parseCjsTopLevelBindings(content: string): Set<string> {
  const names = new Set<string>();
  // Only scan lines before the first describe/it/test block to stay at file scope.
  const firstBlock = content.search(/^\s*(?:describe|it|test)\s*\(/m);
  const header = firstBlock === -1 ? content : content.slice(0, firstBlock);
  for (const m of header.matchAll(/^const\s+\{([^}]+)\}\s*=\s*require\s*\(/gm)) {
    for (const s of m[1].split(',').map((x) => x.trim().replace(/\s*:.+/, '')).filter(Boolean)) names.add(s);
  }
  for (const m of header.matchAll(/^const\s+(\w+)\s*=\s*require\s*\(/gm)) {
    names.add(m[1]);
  }
  return names;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function patchJsFile(
  existing: string,
  results: EnrichedAnalysis[],
): { content: string; blocksAdded: number; importsAdded: number } {
  const esm = isEsmFile(existing);
  const cjsBindings = esm ? new Set<string>() : parseCjsTopLevelBindings(existing);

  // For ESM files: merge any new named imports from stubs into the file's
  // existing import declarations. For CJS files: skip — require() calls in the
  // stub body are self-contained and don't need to be hoisted.
  let content = existing;
  let importsAdded = 0;

  if (esm) {
    const { symbols, bySource } = parseEsmImports(existing);

    const needed = new Map<string, Set<string>>();
    for (const r of results) {
      for (const m of r.testStub.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g)) {
        const src = m[2];
        if (!needed.has(src)) needed.set(src, new Set());
        for (const s of m[1].split(',').map((x) => x.trim()).filter(Boolean)) {
          needed.get(src)!.add(s);
        }
      }
    }

    const freshImportLines: string[] = [];
    for (const [src, syms] of needed) {
      const missing = [...syms].filter((s) => !symbols.has(s));
      if (missing.length === 0) continue;
      importsAdded += missing.length;
      if (bySource.has(src)) {
        const merged = [...bySource.get(src)!, ...missing].join(', ');
        content = content.replace(
          new RegExp(`import\\s*\\{[^}]+\\}\\s*from\\s*['"]${escapeRegExp(src)}['"]`),
          `import { ${merged} } from '${src}'`,
        );
        for (const s of missing) symbols.add(s);
      } else {
        freshImportLines.push(`import { ${missing.join(', ')} } from '${src}';`);
        for (const s of missing) symbols.add(s);
      }
    }

    if (freshImportLines.length > 0) {
      const importMatches = [...content.matchAll(/^import .+$/gm)];
      const last = importMatches[importMatches.length - 1];
      if (last) {
        const insertAt = (last.index ?? 0) + last[0].length;
        content = content.slice(0, insertAt) + '\n' + freshImportLines.join('\n') + content.slice(insertAt);
      } else {
        content = freshImportLines.join('\n') + '\n' + content;
      }
    }
  }

  // De-dup key is (sourceFile, startLine) — one stub per source line covered.
  // Multiple mutants on the same line (e.g. ConditionalExpression + EqualityOperator)
  // test the same missing behaviour; only the first stub is needed.
  const seen = new Set<string>();
  const stubs: string[] = [];
  let blocksAdded = 0;

  for (const r of results) {
    const mutantKey = `${r.mutant.file}::${r.mutant.location.startLine}`;
    if (seen.has(mutantKey)) continue;

    const body = r.testStub
      .split('\n')
      .filter((l) => {
        const trimmed = l.trimStart();
        // For ESM files: strip import lines — they were merged above.
        if (esm && trimmed.startsWith('import ')) return false;
        // For ESM files: strip any require() lines the AI mistakenly included.
        if (esm && /^const\s+\S.*=\s*require\s*\(/.test(trimmed)) return false;
        // For CJS files: strip require() re-declarations for names already bound at file scope.
        if (!esm) {
          const named = trimmed.match(/^const\s+\{([^}]+)\}\s*=\s*require\s*\(/);
          if (named) {
            const names = named[1].split(',').map((s) => s.trim().replace(/\s*:.+/, '')).filter(Boolean);
            if (names.every((n) => cjsBindings.has(n))) return false;
          }
          const bare = trimmed.match(/^const\s+(\w+)\s*=\s*require\s*\(/);
          if (bare && cjsBindings.has(bare[1])) return false;
        }
        return true;
      })
      .join('\n')
      .trim();
    if (!body) continue;

    seen.add(mutantKey);
    stubs.push(body);
    blocksAdded++;
  }

  if (stubs.length === 0) {
    return { content, blocksAdded: 0, importsAdded };
  }

  const appended = stubs.map((s) => `// ${MARKER}\n${s}`).join('\n\n');
  content = content.trimEnd() + '\n\n' + appended + '\n';
  return { content, blocksAdded, importsAdded };
}

/** Extract new `import ...;` lines from a Java stub. */
function javaImports(stub: string): string[] {
  return [...stub.matchAll(/^\s*import\s+[^;]+;/gm)].map((m) => m[0].trim());
}

/** Extract `@Test` methods (and helper methods) from a Java stub, dropping imports/class wrappers. */
function javaMethodBody(stub: string): string {
  // Remove import lines and any wrapping "class X { ... }" shell if present.
  let body = stub.replace(/^\s*import\s+[^;]+;\s*$/gm, '').trim();
  const classMatch = body.match(/class\s+\w+[^{]*\{([\s\S]*)\}\s*$/);
  if (classMatch) {
    body = classMatch[1].trim();
  }
  return body;
}

function patchJavaFile(
  existing: string,
  results: EnrichedAnalysis[],
): { content: string; blocksAdded: number; importsAdded: number } {
  let content = existing;
  let importsAdded = 0;
  let blocksAdded = 0;

  // Merge imports just after the last existing import line (or after package).
  const neededImports: string[] = [];
  for (const r of results) {
    for (const imp of javaImports(r.testStub)) {
      if (!content.includes(imp) && !neededImports.includes(imp)) neededImports.push(imp);
    }
  }
  if (neededImports.length > 0) {
    const importMatches = [...content.matchAll(/^import\s+[^;]+;/gm)];
    const last = importMatches[importMatches.length - 1];
    if (last) {
      const insertAt = (last.index ?? 0) + last[0].length;
      content = content.slice(0, insertAt) + '\n' + neededImports.join('\n') + content.slice(insertAt);
    } else {
      const pkg = content.match(/^package\s+[^;]+;/m);
      if (pkg) {
        const insertAt = (pkg.index ?? 0) + pkg[0].length;
        content = content.slice(0, insertAt) + '\n\n' + neededImports.join('\n') + content.slice(insertAt);
      } else {
        content = neededImports.join('\n') + '\n\n' + content;
      }
    }
    importsAdded = neededImports.length;
  }

  // Gather method bodies, de-duplicated by method signature.
  const seen = new Set<string>();
  const methods: string[] = [];
  for (const r of results) {
    const body = javaMethodBody(r.testStub);
    if (!body) continue;
    const sig = body.match(/\b(?:public|protected|private)?\s*void\s+(\w+)\s*\(/);
    const key = sig ? sig[1] : body.slice(0, 40);
    if (seen.has(key) || content.includes(`void ${key}(`)) continue;
    seen.add(key);
    methods.push(body);
    blocksAdded++;
  }

  if (methods.length === 0) {
    return { content, blocksAdded: 0, importsAdded };
  }

  const indented = methods
    .join('\n\n')
    .split('\n')
    .map((l) => (l.trim() ? '    ' + l : l))
    .join('\n');
  const injection = `\n    // ${MARKER}\n${indented}\n`;

  // Insert before the final closing brace of the test class.
  const lastBrace = content.lastIndexOf('}');
  if (lastBrace === -1) {
    content = content.trimEnd() + '\n' + injection + '\n}';
  } else {
    content = content.slice(0, lastBrace).replace(/\s*$/, '\n') + injection + content.slice(lastBrace);
  }

  return { content, blocksAdded, importsAdded };
}

/**
 * Apply the AI-generated test stubs into the correct test file for each mutant,
 * inserting them at the perfect place (inside the `describe` block for JS/TS,
 * before the class-closing brace for Java) with import merging and
 * de-duplication. Returns a report of what was applied and skipped.
 */
export async function applyTestStubs(
  analyses: EnrichedAnalysis[],
  projectDir: string,
): Promise<PatchResult> {
  const applied: AppliedFile[] = [];
  const skipped: SkippedStub[] = [];

  // Group analyses by their resolved target test file.
  const byFile = new Map<string, EnrichedAnalysis[]>();
  for (const result of analyses) {
    if (!result.testStub || !result.mutant.file) {
      skipped.push({ mutantId: result.mutant.id, reason: 'no test stub generated' });
      continue;
    }
    const target = resolveTargetFile(result, projectDir);
    if (!target) {
      skipped.push({ mutantId: result.mutant.id, reason: 'could not resolve target test file' });
      continue;
    }
    const list = byFile.get(target) ?? [];
    list.push(result);
    byFile.set(target, list);
  }

  for (const [target, results] of byFile) {
    await mkdir(dirname(target), { recursive: true });

    let existing = '';
    let created = false;
    try {
      existing = await readFile(target, 'utf8');
    } catch {
      created = true;
    }

    const language = detectLanguage(target);
    const { content, blocksAdded, importsAdded } =
      language === 'java'
        ? patchJavaFile(existing, results)
        : patchJsFile(existing, results);

    if (blocksAdded === 0 && importsAdded === 0 && !created) {
      // Nothing meaningful to add.
      for (const r of results) {
        skipped.push({ mutantId: r.mutant.id, reason: 'stub already present or unresolved symbols' });
      }
      continue;
    }

    await writeFile(target, content, 'utf8');
    applied.push({
      path: target.startsWith(projectDir + '/') ? target.slice(projectDir.length + 1) : target,
      created,
      blocksAdded,
      importsAdded,
    });
  }

  return { applied, skipped };
}
