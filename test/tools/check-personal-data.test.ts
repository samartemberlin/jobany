import assert from 'node:assert/strict';
import { execSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { findPersonalData } from '../../src/config/privacy.ts';
import { loadAllow } from '../../tools/check-personal-data.ts';

// Strings built by concatenation so this file itself passes check:personal-data.
const AT = '@';
const DOT = '.';

const root = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const allowFile = join(root, 'tools', 'personal-data-allow.txt');

// Load the allow list from file — the same patterns the CLI uses.
const defaultAllow = loadAllow(allowFile);

describe('findPersonalData – email allow list', () => {
  it('ignores a@example.com', () => {
    const text = `a${AT}example${DOT}com`;
    assert.deepEqual(findPersonalData(text, defaultAllow), []);
  });

  it('ignores x@users.noreply.github.com', () => {
    const text = `x${AT}users.noreply.github${DOT}com`;
    assert.deepEqual(findPersonalData(text, defaultAllow), []);
  });

  it(`ignores Dependabot's own support${AT}github${DOT}com in its Signed-off-by line`, () => {
    const text = `Signed-off-by: GitHub <support${AT}github${DOT}com>`;
    assert.deepEqual(findPersonalData(text, defaultAllow), []);
  });

  it('detects another @github.com address as email', () => {
    const text = `bob${AT}github${DOT}com`;
    const res = findPersonalData(text, defaultAllow);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'email');
  });

  it('ignores git@github.com', () => {
    const text = `git${AT}github${DOT}com`;
    assert.deepEqual(findPersonalData(text, defaultAllow), []);
  });

  it('ignores noreply@github.com', () => {
    const text = `noreply${AT}github${DOT}com`;
    assert.deepEqual(findPersonalData(text, defaultAllow), []);
  });

  it('does not flag address with trailing sentence period', () => {
    // "Write to a@example.com." — sentence-ending period must not confuse the allow pattern.
    const text = `Write to a${AT}example${DOT}com.`;
    assert.deepEqual(findPersonalData(text, defaultAllow), []);
  });

  it(`still detects x${AT}example${DOT}com${DOT}evil${DOT}org even when example${DOT}com is allowed`, () => {
    const text = `x${AT}example${DOT}com${DOT}evil${DOT}org`;
    const res = findPersonalData(text, defaultAllow);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'email');
  });
});

describe('findPersonalData – email allow list precision', () => {
  it('suppresses only example.com, leaves real domain and phone on same line', () => {
    const real = `jane${AT}secret-corp${DOT}de`;
    const phone = '+49' + ' 30' + ' 1234567';
    const text = `a${AT}example${DOT}com and ${real} ${phone}`;
    const res = findPersonalData(text, defaultAllow);
    const kinds = res.map((f) => f.kind).sort();
    assert.deepEqual(kinds, ['email', 'phone']);
    assert.equal(res.find((f) => f.kind === 'email')?.match, real);
  });

  it(`detects x${AT}example${DOT}company (extra suffix after ${DOT}com)`, () => {
    const text = `x${AT}example${DOT}company`;
    const res = findPersonalData(text, defaultAllow);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'email');
  });

  it(`suppresses only support${AT}github${DOT}com in Signed-off-by; detects other address after it`, () => {
    const real = `jane${AT}secret-corp${DOT}de`;
    const text = `Signed-off-by: support${AT}github${DOT}com ${real}`;
    const res = findPersonalData(text, defaultAllow);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'email');
    assert.equal(res[0]?.match, real);
  });

  it(`suppresses only support${AT}github${DOT}com in Signed-off-by; detects other address before it`, () => {
    // The broad old pattern "Signed-off-by:.*support@github.com" would cover the whole prefix
    // including any email that appears between "Signed-off-by:" and "support@github.com".
    // The lookbehind pattern must cover only the support@ address itself.
    const real = `jane${AT}secret-corp${DOT}de`;
    const text = `Signed-off-by: ${real} support${AT}github${DOT}com`;
    const res = findPersonalData(text, defaultAllow);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'email');
    assert.equal(res[0]?.match, real);
  });
});

describe('findPersonalData – allow list', () => {
  it('suppresses only the match covered by the allow regex', () => {
    const allowed = `jane${AT}allowed-corp${DOT}de`;
    const notAllowed = `bob${AT}other-corp${DOT}de`;
    const text = `${allowed}\n${notAllowed}`;
    const allow = loadAllow(allowFile);
    // Push a pattern that covers the exact range of the allowed email.
    allow.push(
      new RegExp(`[\\w.%+-]+${AT}allowed-corp\\.de(?!\\.?[\\w-])`, 'gu'),
    );
    const res = findPersonalData(text, allow);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.match, notAllowed);
  });
});

describe('loadAllow', () => {
  it('returns an array of RegExp', () => {
    const allow = loadAllow(allowFile);
    assert.ok(Array.isArray(allow));
    assert.ok(allow.length > 0);
    for (const r of allow) {
      assert.ok(r instanceof RegExp);
    }
  });
});

describe('check-personal-data CLI', () => {
  it('exits 1, omits match content, handles UTF-8 filenames, and reports email inside UTF-8 filename', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cpd-test-'));
    try {
      // Set up a minimal git repo in the temp directory.
      execSync('git init', { cwd: dir, stdio: 'pipe' });
      execSync(`git config user.email "test${AT}example${DOT}com"`, {
        cwd: dir,
        stdio: 'pipe',
      });
      execSync('git config user.name "Test"', { cwd: dir, stdio: 'pipe' });

      // Create a file with a real email address.
      writeFileSync(join(dir, 'secret.md'), `bob${AT}secret-corp${DOT}de\n`);
      // Create a UTF-8 named file that also contains an email.
      const utf8Name = 'Lebenslauf-M\u00fcller.md';
      writeFileSync(
        join(dir, utf8Name),
        `Contact: alice${AT}secret-corp${DOT}de\n`,
      );

      execSync('git add .', { cwd: dir, stdio: 'pipe' });

      const toolPath = join(root, 'tools', 'check-personal-data.ts');
      const result = spawnSync('node', [toolPath], {
        cwd: dir,
        encoding: 'utf8',
      });

      // Must exit 1.
      assert.equal(result.status, 1, `expected exit 1, got ${result.status}`);

      const out = result.stdout ?? '';
      // Output must not contain the match string itself.
      assert.ok(
        !out.includes('secret-corp'),
        'output must not include the email address, only file:line kind',
      );
      // Output must mention the file with personal data.
      assert.ok(out.includes('secret.md'), 'expected secret.md in output');
      // UTF-8 filename with personal data must appear with line number and kind.
      assert.ok(
        out.includes(`${utf8Name}:1 email`),
        `expected "${utf8Name}:1 email" in output, got: ${out}`,
      );
      assert.equal(
        result.error,
        undefined,
        `unexpected error: ${result.error}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('works when the scanned repo has no tools/personal-data-allow.txt', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cpd-nolist-'));
    try {
      execSync('git init', { cwd: dir, stdio: 'pipe' });
      execSync(`git config user.email "test${AT}example${DOT}com"`, {
        cwd: dir,
        stdio: 'pipe',
      });
      execSync('git config user.name "Test"', { cwd: dir, stdio: 'pipe' });

      // No tools/ directory, no allow list anywhere in the scanned repo.
      writeFileSync(join(dir, 'data.md'), `bob${AT}secret-corp${DOT}de\n`);
      execSync('git add .', { cwd: dir, stdio: 'pipe' });

      const toolPath = join(root, 'tools', 'check-personal-data.ts');
      const result = spawnSync('node', [toolPath], {
        cwd: dir,
        encoding: 'utf8',
      });

      // Should find the email and exit 1, without an ENOENT error.
      assert.equal(result.status, 1, `expected exit 1, got ${result.status}`);
      assert.equal(
        result.error,
        undefined,
        `unexpected error: ${result.error}`,
      );
      const out = result.stdout ?? '';
      assert.ok(
        out.includes('data.md'),
        `expected data.md in output, got: ${out}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('an allow list in the scanned repo does not suppress findings', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cpd-isolation-'));
    try {
      execSync('git init', { cwd: dir, stdio: 'pipe' });
      execSync(`git config user.email "test${AT}example${DOT}com"`, {
        cwd: dir,
        stdio: 'pipe',
      });
      execSync('git config user.name "Test"', { cwd: dir, stdio: 'pipe' });

      // The scanned repo has an allow list that would suppress the finding.
      mkdirSync(join(dir, 'tools'));
      const AT2 = AT;
      writeFileSync(
        join(dir, 'tools', 'personal-data-allow.txt'),
        `[\\w.%+-]+${AT2}secret-corp\\.de(?!\\.?[\\w-])`,
      );
      writeFileSync(join(dir, 'data.md'), `bob${AT}secret-corp${DOT}de\n`);
      execSync('git add .', { cwd: dir, stdio: 'pipe' });

      const toolPath = join(root, 'tools', 'check-personal-data.ts');
      const result = spawnSync('node', [toolPath], {
        cwd: dir,
        encoding: 'utf8',
      });

      // The scanned repo's allow list must have no effect; the tool uses its own.
      assert.equal(
        result.status,
        1,
        `expected exit 1 (scanned repo allow list must not suppress); got ${result.status}`,
      );
      assert.equal(
        result.error,
        undefined,
        `unexpected error: ${result.error}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
