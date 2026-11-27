import { readFile } from 'fs/promises';
import { dirname, relative, join } from 'path';
import { parseStringPromise } from 'xml2js';
import { MutguardError, type MutationReport, type SurvivingMutant, type MutantStatus } from '../types.js';

const MUTATOR_SHORT_NAMES: Record<string, string> = {
  ConditionalsBoundaryMutator: 'CONDITIONALS_BOUNDARY',
  NegateConditionalsMutator: 'NEGATE_CONDITIONALS',
  MathMutator: 'MATH',
  VoidMethodCallsMutator: 'VOID_METHOD_CALLS',
  ReturnValsMutator: 'RETURN_VALS',
  IncrementsMutator: 'INCREMENTS',
  InvertNegsMutator: 'INVERT_NEGS',
  RemoveConditionalsMutator: 'REMOVE_CONDITIONALS',
  EmptyObjectReturnValsMutator: 'EMPTY_OBJECT_RETURNS',
  NullReturnValsMutator: 'NULL_RETURNS',
  PrimitiveReturnsMutator: 'PRIMITIVE_RETURNS',
  BooleanTrueReturnValsMutator: 'TRUE_RETURNS',
  BooleanFalseReturnValsMutator: 'FALSE_RETURNS',
};

function shortMutatorName(fqn: string): string {
  const last = fqn.split('.').pop() ?? fqn;
  return MUTATOR_SHORT_NAMES[last] ?? last.replace('Mutator', '').toUpperCase();
}

export async function parsePitReport(reportPath: string, projectDir?: string): Promise<MutationReport> {
  // Derive path prefix relative to projectDir by stripping target/pit-reports/... from the report path.
  // e.g. <projectDir>/srv/target/pit-reports/mutations.xml → "srv/"
  let modulePrefix = '';
  if (projectDir) {
    const reportDir = dirname(reportPath);
    // Walk up until we find the segment named "target"
    const targetIdx = reportDir.split('/').lastIndexOf('target');
    if (targetIdx !== -1) {
      const moduleRoot = reportDir.split('/').slice(0, targetIdx).join('/');
      const rel = relative(projectDir, moduleRoot);
      if (rel && rel !== '.') modulePrefix = rel + '/';
    }
  }
  let xml: string;
  try {
    xml = await readFile(reportPath, 'utf8');
  } catch {
    throw new MutguardError(`Cannot read PIT report: ${reportPath}`, 'PARSE_ERROR');
  }

  let parsed: unknown;
  try {
    parsed = await parseStringPromise(xml, { explicitArray: true });
  } catch {
    throw new MutguardError(`Failed to parse PIT XML at ${reportPath}`, 'PARSE_ERROR');
  }

  const root = parsed as Record<string, unknown>;
  const mutationsRoot = root['mutations'] as Record<string, unknown> | undefined;
  if (!mutationsRoot) {
    throw new MutguardError('Unexpected PIT XML structure: missing <mutations> root', 'PARSE_ERROR');
  }

  const rawMutations = (mutationsRoot['mutation'] as unknown[]) ?? [];
  const surviving: SurvivingMutant[] = [];
  let total = 0;
  let killed = 0;

  for (const raw of rawMutations) {
    const m = raw as Record<string, unknown>;
    const attrs = (m['$'] as Record<string, string>) ?? {};
    const status = attrs['status'] ?? '';
    const detected = attrs['detected'] ?? 'false';
    total++;

    if (detected === 'true') {
      killed++;
      continue;
    }

    const mutantStatus: MutantStatus =
      status === 'NO_COVERAGE' || attrs['numberOfTestsRun'] === '0' ? 'NoCoverage' : 'Survived';

    const lineNumber = parseInt(String((m['lineNumber'] as string[])?.[0] ?? '0'), 10);
    const mutatorFqn = String((m['mutator'] as string[])?.[0] ?? '');
    const sourceFile = String((m['sourceFile'] as string[])?.[0] ?? '');
    const mutatedClass = String((m['mutatedClass'] as string[])?.[0] ?? '');
    const description = String((m['description'] as string[])?.[0] ?? '');

    const classPath = mutatedClass.replace(/\./g, '/');
    const file = `${modulePrefix}src/main/java/${classPath.substring(0, classPath.lastIndexOf('/'))}/${sourceFile}`;

    surviving.push({
      id: `${sourceFile}:${lineNumber}:${mutatorFqn}`,
      file,
      location: { startLine: lineNumber, endLine: lineNumber },
      mutatorName: shortMutatorName(mutatorFqn),
      originalCode: '',
      mutatedCode: description,
      status: mutantStatus,
      coveredByTests: [],
    });
  }

  const score = total === 0 ? 100 : Math.round((killed / total) * 100);

  return {
    projectType: 'java-pit',
    totalMutants: total,
    killedMutants: killed,
    survivingMutants: surviving,
    score,
  };
}
