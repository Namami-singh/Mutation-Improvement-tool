import { describe, it, expect } from 'vitest';
import { parseStrykerReport } from '../src/parser/stryker-json-parser.js';
import { parsePitReport } from '../src/parser/pit-xml-parser.js';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturePath = (name: string) => join(__dirname, 'fixtures', name);

describe('Stryker v6 parser', () => {
  it('parses surviving and NoCoverage mutants', async () => {
    const report = await parseStrykerReport(fixturePath('stryker-v6.json'));
    expect(report.projectType).toBe('node-stryker');
    expect(report.totalMutants).toBe(3);
    expect(report.killedMutants).toBe(1);
    expect(report.survivingMutants).toHaveLength(2);
    expect(report.score).toBe(33);
  });

  it('extracts mutant fields correctly', async () => {
    const report = await parseStrykerReport(fixturePath('stryker-v6.json'));
    const survived = report.survivingMutants.find((m) => m.status === 'Survived');
    expect(survived).toBeDefined();
    expect(survived!.file).toBe('src/calculator.ts');
    expect(survived!.location.startLine).toBe(5);
    expect(survived!.mutatorName).toBe('ConditionalExpression');
    expect(survived!.originalCode).toBe('x > 0');
    expect(survived!.mutatedCode).toBe('true');
    expect(survived!.coveredByTests).toContain('should return zero for negative input');
  });

  it('extracts NoCoverage mutant', async () => {
    const report = await parseStrykerReport(fixturePath('stryker-v6.json'));
    const noCov = report.survivingMutants.find((m) => m.status === 'NoCoverage');
    expect(noCov).toBeDefined();
    expect(noCov!.file).toBe('src/validator.ts');
    expect(noCov!.coveredByTests).toHaveLength(0);
  });
});

describe('Stryker v5 parser', () => {
  it('parses files-map format', async () => {
    const report = await parseStrykerReport(fixturePath('stryker-v5.json'));
    expect(report.projectType).toBe('node-stryker');
    expect(report.totalMutants).toBe(3);
    expect(report.survivingMutants).toHaveLength(2);
  });

  it('includes file name from map key', async () => {
    const report = await parseStrykerReport(fixturePath('stryker-v5.json'));
    const survived = report.survivingMutants.find((m) => m.status === 'Survived');
    expect(survived!.file).toBe('src/calculator.ts');
  });
});

describe('PIT XML parser', () => {
  it('parses survived and NoCoverage mutants', async () => {
    const report = await parsePitReport(fixturePath('pit-mutations.xml'));
    expect(report.projectType).toBe('java-pit');
    expect(report.totalMutants).toBe(3);
    expect(report.killedMutants).toBe(1);
    expect(report.survivingMutants).toHaveLength(2);
    expect(report.score).toBe(33);
  });

  it('maps PIT mutator FQN to short name', async () => {
    const report = await parsePitReport(fixturePath('pit-mutations.xml'));
    const mathMutant = report.survivingMutants.find((m) => m.mutatorName === 'MATH');
    expect(mathMutant).toBeDefined();
    expect(mathMutant!.location.startLine).toBe(12);
  });

  it('marks NoCoverage for numberOfTestsRun=0', async () => {
    const report = await parsePitReport(fixturePath('pit-mutations.xml'));
    const noCov = report.survivingMutants.find((m) => m.status === 'NoCoverage');
    expect(noCov).toBeDefined();
    expect(noCov!.mutatorName).toBe('CONDITIONALS_BOUNDARY');
  });
});
