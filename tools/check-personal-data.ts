/**
 * CLI: scans tracked files and recent commit metadata for personal data.
 * Detection logic lives in src/config/privacy.ts.
 */
import { execSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { type Finding, findPersonalData } from '../src/config/privacy.ts';

export type { Finding };

/**
 * Loads allow patterns from a file. Each non-blank, non-comment line is a plain
 * regex string; flags g and u are added automatically.
 */
export function loadAllow(allowFile: string): RegExp[] {
  return readFileSync(allowFile, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => new RegExp(l, 'gu'));
}

export { findPersonalData };

// CLI entry point.
if (import.meta.main) {
  const repoRoot = execSync('git rev-parse --show-toplevel', {
    encoding: 'utf8',
  }).trim();

  const allowFile = join(import.meta.dirname, 'personal-data-allow.txt');
  const allow = loadAllow(allowFile);

  // Get tracked files via null-delimited output to handle UTF-8 filenames.
  let filesBuf: Buffer;
  try {
    filesBuf = execSync('git ls-files -z --no-recurse-submodules', {
      cwd: repoRoot,
    });
  } catch {
    process.stderr.write('check-personal-data: could not run git ls-files\n');
    process.exit(2);
  }

  const files = filesBuf
    .toString('utf8')
    .split('\0')
    .filter((f) => f && f !== 'package-lock.json');

  let anyFound = false;

  for (const rel of files) {
    // Skip submodule directory entries (they are directories, not files).
    const abs = join(repoRoot, rel);
    let isFile: boolean;
    try {
      isFile = statSync(abs).isFile();
    } catch (e) {
      process.stderr.write(`check-personal-data: cannot stat ${rel}: ${e}\n`);
      process.exit(2);
    }
    if (!isFile) continue;

    let text: string;
    try {
      const buf = readFileSync(abs);
      // Skip binaries (null byte present).
      if (buf.includes(0)) continue;
      text = buf.toString('utf8');
    } catch (e) {
      process.stderr.write(`check-personal-data: cannot read ${rel}: ${e}\n`);
      process.exit(2);
    }

    const findings = findPersonalData(text, allow);
    for (const f of findings) {
      process.stdout.write(`${rel}:${f.line} ${f.kind}\n`);
      anyFound = true;
    }
  }

  // Check commit author/committer addresses and messages for commits not yet on origin/main.
  // Check that origin/main exists first; any other git error fails the run.
  let hasOriginMain = false;
  try {
    execSync('git rev-parse --verify origin/main', {
      cwd: repoRoot,
      stdio: 'pipe',
    });
    hasOriginMain = true;
  } catch {
    // origin/main doesn't exist (fresh local repo, no remote pushed yet); skip.
  }

  if (hasOriginMain) {
    const log = execSync(
      'git log --no-merges --format=%ae%n%ce%n----%n%B%n====%n origin/main..HEAD',
      { cwd: repoRoot, maxBuffer: 10 * 1024 * 1024 },
    ).toString();
    if (log.trim()) {
      const findings = findPersonalData(log, allow);
      for (const f of findings) {
        process.stdout.write(`<commit>:${f.line} ${f.kind}\n`);
        anyFound = true;
      }
    }
  }

  if (anyFound) process.exit(1);
}
