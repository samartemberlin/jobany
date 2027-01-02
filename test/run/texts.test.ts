import assert from 'node:assert/strict';
import test from 'node:test';
import type { Job } from '../../src/pipeline/keys.ts';
import { fetchTexts, type TextDeps } from '../../src/run/texts.ts';

const job = (key: string): Job => ({
  key,
  url: `https://jobs.example/${key}`,
  company: 'Acme',
  title: 'Event Manager',
});
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function load(keys: string[], deps: Partial<TextDeps>) {
  const logs: string[] = [];
  const results = new Map<string, string | null>();
  await fetchTexts(
    keys.map(job),
    {
      deadline: Date.now() + 60_000,
      log: (s) => logs.push(s),
      fetchJd: async () => ({ jd: 'text', meta: {} }),
      ...deps,
    },
    ({ key }, found, error) => {
      assert.ok(!results.has(key), `${key} came twice`);
      assert.equal(found === null, error !== null);
      results.set(key, error);
    },
  );
  return { results, logs };
}

test('LinkedIn one at a time, while up to six others load', async () => {
  const running = { linkedin: 0, other: 0 };
  const most = { linkedin: 0, other: 0, both: 0 };
  const keys = Array.from({ length: 30 }, (_, i) =>
    i % 3 ? `ba:${i}` : `linkedin:${i}`,
  );
  const { results } = await load(keys, {
    fetchJd: async ({ key }) => {
      const kind = key.startsWith('linkedin:') ? 'linkedin' : 'other';
      running[kind]++;
      most[kind] = Math.max(most[kind], running[kind]);
      if (running.linkedin && running.other) most.both++;
      await pause(5);
      running[kind]--;
      return { jd: 'text', meta: {} };
    },
  });
  assert.equal(results.size, 30);
  assert.equal(most.linkedin, 1);
  assert.equal(most.other, 6);
  assert.ok(most.both > 0);
});

test('a text that fails names the reason and stops no other', async () => {
  const { results, logs } = await load(['a', 'b', 'c', 'd'], {
    fetchJd: async ({ key }, o) => {
      if (key === 'a') throw new Error('broken');
      if (key === 'b') {
        o?.log?.('first try');
        o?.log?.('HTTP 404');
      }
      return key === 'd' ? { jd: 'text', meta: {} } : null;
    },
  });
  assert.deepEqual(Object.fromEntries(results), {
    a: 'broken',
    b: 'HTTP 404',
    c: 'no readable text on the page',
    d: null,
  });
  assert.deepEqual(logs.sort(), [
    'HTTP 404',
    'a: posting text: broken',
    'first try',
  ]);
});

test('after the deadline nothing is asked, and every job still comes back', async () => {
  let asked = 0;
  const { results } = await load(['linkedin:1', 'linkedin:2', 'ba:1'], {
    deadline: Date.now() - 1,
    fetchJd: async () => {
      asked++;
      return null;
    },
  });
  assert.equal(asked, 0);
  assert.deepEqual([...results.values()], Array(3).fill('out of time'));
});

test('a request that never ends is given up after the deadline', async () => {
  const { results } = await load(['linkedin:1', 'linkedin:2', 'ba:1'], {
    deadline: Date.now() + 50,
    graceMs: 20,
    fetchJd: () => new Promise(() => {}),
  });
  assert.match(results.get('linkedin:1')!, /given up/);
  assert.match(results.get('ba:1')!, /given up/);
  assert.equal(results.get('linkedin:2'), 'out of time');
});
