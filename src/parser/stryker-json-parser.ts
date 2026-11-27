import { readFile } from 'fs/promises';
import { MutguardError, type MutationReport, type SurvivingMutant, type MutantStatus } from '../types.js';

interface StrykerV6Mutant {
  id: string;
  mutatorName: string;
  fileName: string;
  location: {
    start: { line: number; column: number };
    end: { line: number; column: number };
  };
  replacement?: string;
  original?: string;
  status: string;
  coveredBy?: string[];
  killedBy?: string[];
  static?: boolean;
}

interface StrykerV6Report {
  schemaVersion: string;
  mutants: StrykerV6Mutant[];
}

interface StrykerV5FileMutant {
  id: string;
  mutatorName: string;
  location: {
    start: { line: number; column: number };
    end: { line: number; column: number };
  };
  replacement?: string;
  original?: string;
  status: string;
  coveredBy?: string[];
  killedBy?: string[];
}

interface StrykerV5Report {
  files: Record<string, { mutants: StrykerV5FileMutant[] }>;
}

function toMutantStatus(status: string): MutantStatus | null {
  if (status === 'Survived') return 'Survived';
  if (status === 'NoCoverage') return 'NoCoverage';
  return null;
}

// Statuses that are not part of the mutation score denominator.
// Ignored = excluded by Stryker config (e.g. out-of-scope files, static mutants).
// CompileError = mutant couldn't compile; not a test quality signal.
// These must be excluded from both total and killed so they don't inflate the score.
const EXCLUDED_STATUSES = new Set(['Ignored', 'CompileError', 'Pending']);

// Timeout counts as killed — a test that times out did detect the mutation.
const KILLED_STATUSES = new Set(['Killed', 'Timeout']);

export async function parseStrykerReport(reportPath: string): Promise<MutationReport> {
  let raw: unknown;
  try {
    const text = await readFile(reportPath, 'utf8');
    raw = JSON.parse(text);
  } catch {
    throw new MutguardError(`Cannot read or parse Stryker report: ${reportPath}`, 'PARSE_ERROR');
  }

  const obj = raw as Record<string, unknown>;
  let allMutants: Array<{ file: string; mutant: StrykerV5FileMutant }> = [];

  if ('schemaVersion' in obj && 'mutants' in obj && Array.isArray((obj as unknown as StrykerV6Report).mutants)) {
    const report = obj as unknown as StrykerV6Report;
    allMutants = report.mutants.map((m) => ({ file: m.fileName, mutant: m }));
  } else if ('files' in obj) {
    const report = obj as unknown as StrykerV5Report;
    for (const [file, data] of Object.entries(report.files)) {
      for (const mutant of data.mutants) {
        allMutants.push({ file, mutant });
      }
    }
  } else {
    throw new MutguardError('Unrecognized Stryker report format', 'PARSE_ERROR');
  }

  const surviving: SurvivingMutant[] = [];
  let total = 0;
  let killed = 0;

  for (const { file, mutant } of allMutants) {
    // Skip mutants that don't participate in the mutation score at all.
    if (EXCLUDED_STATUSES.has(mutant.status)) continue;

    total++;

    if (KILLED_STATUSES.has(mutant.status)) {
      killed++;
      continue;
    }

    const status = toMutantStatus(mutant.status);
    if (status === null) {
      // Unknown status — treat conservatively as killed so we don't surface it.
      killed++;
      continue;
    }

    surviving.push({
      id: String(mutant.id),
      file,
      location: {
        startLine: mutant.location.start.line,
        endLine: mutant.location.end.line,
        startColumn: mutant.location.start.column,
        endColumn: mutant.location.end.column,
      },
      mutatorName: mutant.mutatorName,
      originalCode: mutant.original ?? '',
      mutatedCode: mutant.replacement ?? '',
      status,
      coveredByTests: mutant.coveredBy ?? [],
    });
  }

  const score = total === 0 ? 100 : Math.round((killed / total) * 100);

  return {
    projectType: 'node-stryker',
    totalMutants: total,
    killedMutants: killed,
    survivingMutants: surviving,
    score,
  };
}
