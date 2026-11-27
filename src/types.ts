export type ProjectType = 'java-pit' | 'node-stryker';
export type MutantStatus = 'Survived' | 'NoCoverage';
export type Language = 'java' | 'typescript' | 'javascript';
export type TestFramework = 'junit5' | 'jest' | 'mocha' | 'vitest' | 'unknown';

export interface Location {
  startLine: number;
  endLine: number;
  startColumn?: number;
  endColumn?: number;
}

export interface SurvivingMutant {
  id: string;
  file: string;
  location: Location;
  mutatorName: string;
  originalCode: string;
  mutatedCode: string;
  status: MutantStatus;
  coveredByTests: string[];
}

export interface MutationReport {
  projectType: ProjectType;
  totalMutants: number;
  killedMutants: number;
  survivingMutants: SurvivingMutant[];
  score: number;
}

export interface MutantContext {
  mutant: SurvivingMutant;
  sourceSnippet: string;
  testFileContent: string | null;
  testFilePath: string | null;
  testFileBindings: string[];   // top-level names already declared in the test file
  language: Language;
  testFramework: TestFramework;
}

export interface AnalysisResult {
  mutant: SurvivingMutant;
  explanation: string;
  testStub: string;
  estimatedScoreDelta: number;
}

export interface VerifyResult {
  passed: boolean;
  output: string;
}

export interface RetryContext {
  attemptNumber: number;
  previousStub: string;
  failureOutput: string;
}

export interface CheckResult {
  report: MutationReport;
  analyses: AnalysisResult[];
  exitCode: 0 | 1;
}

export interface RunOptions {
  projectDir: string;
  changedFilesOnly: boolean;
  timeout: number;
}

export class MutguardError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'MutguardError';
    this.code = code;
  }
}
