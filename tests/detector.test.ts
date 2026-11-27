import { describe, it, expect } from 'vitest';
import { detectProject } from '../src/detector/project-detector.js';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import { mkdtemp, writeFile, rm } from 'fs/promises';
import { tmpdir } from 'os';

const __dirname = dirname(fileURLToPath(import.meta.url));

async function makeTempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'mutguard-test-'));
}

describe('detectProject', () => {
  it('detects Java project from pom.xml', async () => {
    const dir = await makeTempDir();
    try {
      await writeFile(join(dir, 'pom.xml'), '<project/>', 'utf8');
      const type = await detectProject(dir);
      expect(type).toBe('java-pit');
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it('detects Node project from package.json', async () => {
    const dir = await makeTempDir();
    try {
      await writeFile(join(dir, 'package.json'), '{}', 'utf8');
      const type = await detectProject(dir);
      expect(type).toBe('node-stryker');
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it('prefers java-pit when both pom.xml and package.json exist', async () => {
    const dir = await makeTempDir();
    try {
      await writeFile(join(dir, 'pom.xml'), '<project/>', 'utf8');
      await writeFile(join(dir, 'package.json'), '{}', 'utf8');
      const type = await detectProject(dir);
      expect(type).toBe('java-pit');
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it('throws NO_PROJECT_DETECTED for empty directory', async () => {
    const dir = await makeTempDir();
    try {
      await expect(detectProject(dir)).rejects.toMatchObject({ code: 'NO_PROJECT_DETECTED' });
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});
