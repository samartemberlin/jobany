import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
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

describe('workflows', () => {
  const workflowDir = join(root, '.github', 'workflows');
  const workflowFiles = readdirSync(workflowDir).filter(
    (f) => f.endsWith('.yml') || f.endsWith('.yaml'),
  );

  for (const file of workflowFiles) {
    const content = read(join('.github', 'workflows', file));

    // A workflow is workflow_call-only if its only trigger is workflow_call.
    const isWorkflowCallOnly =
      /^on:\s*\n\s+workflow_call:/m.test(content) &&
      !/^on:\s*\{/.test(content) &&
      !/ push:/.test(content) &&
      !/ pull_request[^_]/.test(content) &&
      !/ workflow_dispatch:/.test(content) &&
      !/ schedule:/.test(content);

    it(`${file}: no pull_request_target (unless workflow_call-only)`, () => {
      if (isWorkflowCallOnly) return;
      assert.ok(
        !content.includes('pull_request_target'),
        `${file} uses pull_request_target`,
      );
    });

    it(`${file}: no secrets.* except secrets.GITHUB_TOKEN (unless workflow_call-only)`, () => {
      if (isWorkflowCallOnly) return;
      const secretRefs = content.match(/secrets\.\w+/g) ?? [];
      for (const ref of secretRefs) {
        assert.equal(
          ref,
          'secrets.GITHUB_TOKEN',
          `${file} references secret ${ref} (only GITHUB_TOKEN allowed in public repo)`,
        );
      }
    });

    it(`${file}: no secrets: inherit or secrets[ (unless workflow_call-only)`, () => {
      if (isWorkflowCallOnly) return;
      assert.ok(
        !content.includes('secrets: inherit'),
        `${file} uses secrets: inherit`,
      );
      assert.ok(!content.includes('secrets['), `${file} uses secrets[`);
    });

    it(`${file}: every external uses: is pinned to a 40-hex SHA`, () => {
      const usesPattern = /uses:\s+([^\s@]+)@([^\s]+)/g;
      for (
        let m = usesPattern.exec(content);
        m !== null;
        m = usesPattern.exec(content)
      ) {
        const action = m[1] ?? '';
        const ref = m[2] ?? '';
        // Local path references (./...) don't need a SHA.
        if (action.startsWith('./') || action.startsWith('../')) continue;
        assert.ok(
          /^[0-9a-f]{40}$/i.test(ref),
          `${file}: uses: ${action}@${ref} is not pinned to a 40-hex SHA`,
        );
      }
    });
  }
});
