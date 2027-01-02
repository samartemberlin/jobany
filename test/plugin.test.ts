import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const ROOT = new URL('..', import.meta.url).pathname;
const PLUGIN = join(ROOT, 'plugins/job-search');
const read = (file: string) => readFileSync(file, 'utf8');
const { version } = JSON.parse(
  read(join(PLUGIN, '.claude-plugin/plugin.json')),
) as { version: string };

describe('the plugin', () => {
  it('is listed in the marketplace', () => {
    const { plugins } = JSON.parse(
      read(join(ROOT, '.claude-plugin/marketplace.json')),
    ) as { plugins: { name: string; source: string }[] };
    assert.deepEqual(
      plugins.map(({ name, source }) => ({ name, source })),
      [{ name: 'job-search', source: './plugins/job-search' }],
    );
  });

  for (const name of readdirSync(join(PLUGIN, 'skills')))
    it(`skill ${name} has a name, says when to use it, and is short`, () => {
      const text = read(join(PLUGIN, 'skills', name, 'SKILL.md'));
      assert.match(
        text,
        new RegExp(`^---\\nname: ${name}\\ndescription: Use when .+\\n---\\n`),
      );
      assert.ok(text.split('\n').length <= 120);
    });

  it('tells its own version', () => {
    const skill = read(join(PLUGIN, 'skills/plugin-check/SKILL.md'));
    assert.ok(skill.includes(`version ${version}.`));
  });
});
