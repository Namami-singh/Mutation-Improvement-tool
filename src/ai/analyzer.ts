import Anthropic from '@anthropic-ai/sdk';
import { MutguardError, type AnalysisResult, type MutantContext, type RetryContext } from '../types.js';

const MODEL = 'claude-sonnet-4-6';

const SYSTEM_PROMPT = `You are mutguard, an AI assistant that helps developers improve mutation testing scores.
You receive a surviving mutant — a code change that was NOT caught by any test — and you:
1. Explain clearly WHY the mutant survived (what specific behavior is not asserted)
2. Generate a ready-to-paste test that would kill this mutant

Be precise and minimal. The test stub must be syntactically correct and target the exact case the mutation exposes. Do not pad with unnecessary test cases.

CRITICAL for JavaScript/TypeScript test stubs:
- ALWAYS wrap every it()/test() block inside a self-contained describe() block.
- The describe() block MUST include its own beforeEach() that sets up all stubs/mocks it needs (using sinon.createSandbox() or sinon.stub()) and an afterEach() that restores them (sandbox.restore() or sinon.restore()).
- NEVER reference variables (stubs, mocks, helpers) from the surrounding file's scope — the stub is appended at the top level of the test file and has no access to outer describe() locals.
- Every require() or import needed by the stub must be included inside the describe() or at the top of the stub itself.

CRITICAL for test naming — the generated test will live alongside human-written tests permanently:
- NEVER include line numbers, mutant IDs, mutation type names, or the word "mutant" in describe() labels or it() descriptions.
- Write describe() and it() text as you would for any production test: describe the behaviour under test, not the mutation. Example: describe("messageController signalType header") not describe("Kill mutant 965 line 783").`;

function detectModuleStyle(testFileContent: string | null): 'esm' | 'cjs' {
  if (!testFileContent) return 'esm';
  if (/^\s*import\s+/m.test(testFileContent)) return 'esm';
  if (/\brequire\s*\(/.test(testFileContent)) return 'cjs';
  return 'esm';
}


function buildUserPrompt(ctx: MutantContext, retryCtx?: RetryContext): string {
  const { mutant, sourceSnippet, testFileContent, testFilePath, language, testFramework } = ctx;

  const codeLang = language === 'java' ? 'java' : language === 'typescript' ? 'typescript' : 'javascript';
  const testCodeLang = testFramework === 'junit5' ? 'java' : codeLang;
  const moduleStyle = detectModuleStyle(testFileContent);

  let prompt = `## Surviving Mutant

File: ${mutant.file}
Line: ${mutant.location.startLine}
Mutation type: ${mutant.mutatorName}
${mutant.originalCode ? `Original code: \`${mutant.originalCode}\`` : ''}
${mutant.mutatedCode ? `Mutated to: \`${mutant.mutatedCode}\`` : ''}
Status: ${mutant.status === 'NoCoverage' ? 'No test ever reached this line' : 'Tests ran but did not detect the mutation'}
${mutant.coveredByTests.length > 0 ? `Covered by tests: ${mutant.coveredByTests.slice(0, 5).join(', ')}` : ''}

## Source context (${language})

\`\`\`${codeLang}
${sourceSnippet}
\`\`\`

`;

  if (testFileContent !== null) {
    prompt += `## Existing tests in ${testFilePath}

\`\`\`${codeLang}
${testFileContent}
\`\`\`

`;
    if (ctx.testFileBindings.length > 0) {
      prompt += `## Already declared at file scope in the test file (DO NOT re-declare these with require/import):
${ctx.testFileBindings.join(', ')}

`;
    }
  } else {
    prompt += `## Existing tests\nNo test file found adjacent to this source file.\n\n`;
  }

  const jsExample = codeLang !== 'java' ? (moduleStyle === 'esm' ? `
For JavaScript/TypeScript, the stub must follow this pattern using ESM imports — no exceptions:

\`\`\`${testCodeLang}
import { SomeExport } from './some-module'; // ESM import — NEVER use require()
describe("<concise description>", () => {
  let sandbox;
  beforeEach(() => {
    sandbox = sinon.createSandbox();
    // set up every stub this test needs here
  });
  afterEach(() => sandbox.restore());

  it("<test title>", async () => {
    // test body — references only locals defined above, never outer-scope variables
  });
});
\`\`\`
` : `
For JavaScript/TypeScript, the stub must follow this pattern using CommonJS require — no exceptions:

\`\`\`${testCodeLang}
const { SomeExport } = require('./some-module'); // CJS require — NEVER use import statements
describe("<concise description>", () => {
  let sandbox;
  beforeEach(() => {
    sandbox = sinon.createSandbox();
    // set up every stub this test needs here
  });
  afterEach(() => sandbox.restore());

  it("<test title>", async () => {
    // test body — references only locals defined above, never outer-scope variables
  });
});
\`\`\`
`) : '';

  prompt += `## Test framework in use: ${testFramework}
${jsExample}
---

`;

  if (retryCtx) {
    const stubSection = retryCtx.previousStub
      ? `### What you generated last time\n\`\`\`${testCodeLang}\n${retryCtx.previousStub}\n\`\`\``
      : `### What you generated last time\n(Your previous response contained no fenced code block — the parser found nothing to extract.)`;

    prompt += `## Attempt ${retryCtx.attemptNumber} failed — do NOT repeat the same mistake

${stubSection}

### Why it failed
\`\`\`
${retryCtx.failureOutput}
\`\`\`

Study the errors above carefully. Common causes:
- Missing or wrong import / package statement
- Unresolvable class or method name — use fully-qualified names if unsure
- Static mock setup incorrect for this framework version
- Test method has a compile error (missing semicolon, wrong generics, etc.)

Generate a NEW test that fixes every error shown above. Do not reuse code that caused a failure.

IMPORTANT: You MUST still respond using the exact format below — including the "### Suggested test" heading and the fenced code block. Do not skip the heading or the code block.

`;
  }

  prompt += `Respond in exactly this format:

### Why this mutant survived
<1-3 sentences explaining the specific assertion gap>

### Suggested test (${testFramework})
\`\`\`${testCodeLang}
<complete, ready-to-paste test method or test block>
\`\`\`
`;

  return prompt;
}

function parseResponse(text: string, estimatedScoreDelta: number, ctx: MutantContext): AnalysisResult {
  const explanationMatch = text.match(/### Why this mutant survived\s*([\s\S]+?)(?=###|\z)/);
  const explanation = explanationMatch ? explanationMatch[1].trim() : text.trim();

  const codeBlockMatch =
    text.match(/### Suggested test[^\n]*\n\s*```[^\n]*\n([\s\S]+?)```/) ??
    // Fallback: response was truncated before the closing fence — grab everything after the opening fence
    text.match(/### Suggested test[^\n]*\n\s*```[^\n]*\n([\s\S]+)$/);
  const testStub = codeBlockMatch ? codeBlockMatch[1].trim() : '';

  return {
    mutant: ctx.mutant,
    explanation,
    testStub,
    estimatedScoreDelta,
  };
}

export async function analyzeMutant(
  ctx: MutantContext,
  totalMutants: number,
  opts: { onChunk?: (text: string) => void; retryCtx?: RetryContext } = {}
): Promise<AnalysisResult> {
  const apiKey = process.env['ANTHROPIC_API_KEY'];
  if (!apiKey) {
    throw new MutguardError(
      'ANTHROPIC_API_KEY environment variable is not set.\n' +
        'Get a key at https://console.anthropic.com and set it:\n' +
        '  export ANTHROPIC_API_KEY=sk-ant-...\n' +
        'Or run with --no-ai to skip AI analysis.',
      'NO_API_KEY'
    );
  }

  const baseURL = process.env['ANTHROPIC_BASE_URL'];
  const client = new Anthropic({ apiKey, ...(baseURL ? { baseURL } : {}) });
  const estimatedScoreDelta = totalMutants === 0 ? 0 : Math.round((1 / totalMutants) * 100 * 10) / 10;
  const userPrompt = buildUserPrompt(ctx, opts.retryCtx);

  let fullText = '';

  try {
    const stream = client.messages.stream({
      model: MODEL,
      max_tokens: 4096,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: userPrompt }],
    });

    for await (const event of stream) {
      if (
        event.type === 'content_block_delta' &&
        event.delta.type === 'text_delta'
      ) {
        const chunk = event.delta.text;
        fullText += chunk;
        opts.onChunk?.(chunk);
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new MutguardError(`Claude API error: ${msg}`, 'AI_API_ERROR');
  }

  return parseResponse(fullText, estimatedScoreDelta, ctx);
}
