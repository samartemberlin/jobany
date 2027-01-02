import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

describe('CLAUDE.md', () => {
  it('is exactly one line: @AGENTS.md', () => {
    const content = read('CLAUDE.md');
    assert.equal(content.trim(), '@AGENTS.md');
    assert.equal(content.split('\n').filter((l) => l.trim()).length, 1);
  });
});

describe('INVARIANTS.md', () => {
  it('contains each number 1–21, exactly once, in order', () => {
    const content = read('INVARIANTS.md');
    // Collect rule numbers as an array so duplicate numbers cause a mismatch.
    const found: number[] = [];
    const pattern = /(?:^|\n)\s*(?:\*{0,2})(\d{1,2})\.(?:\*{0,2})/g;
    for (let m = pattern.exec(content); m !== null; m = pattern.exec(content)) {
      found.push(Number(m[1]));
    }
    found.sort((a, b) => a - b);
    const expected = Array.from({ length: 21 }, (_, i) => i + 1);
    assert.deepEqual(
      found,
      expected,
      'INVARIANTS.md must contain exactly rules 1–21 with no duplicates',
    );
  });

  it('does not use personal pronouns', () => {
    const content = read('INVARIANTS.md');
    assert.ok(
      !/\b(her|hers|she)\b/i.test(content),
      'INVARIANTS.md must use "the user"/"they", not gendered pronouns',
    );
  });
});
