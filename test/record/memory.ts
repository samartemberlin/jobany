// Started by record.test.ts in a process of its own: records 3,000 long jobs and prints the memory used.
import { createReadStream, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRecord } from '../../src/record/record.ts';
import { filtered, job, SECRET, summary } from './helpers.ts';

const JOBS = 3000;
const dir = mkdtempSync(join(tmpdir(), 'jobany-memory-'));
try {
  const record = openRecord({
    dir,
    part: 'ingest',
    configDir: join(dir, 'none'),
    secrets: [SECRET],
    print: () => {},
  });
  const heap = () => {
    globalThis.gc?.();
    return process.memoryUsage().heapUsed;
  };
  const before = heap();
  const found: string[] = [];
  for (let i = 0; i < JOBS; i++) {
    const key = `made-up:${i}`;
    // "ł" takes two bytes a character, and the title is a piece of the text, as in a fetched page.
    const text = Buffer.from(
      `Event Assistant number ${i} `.padEnd(20_000, 'ł'),
    ).toString();
    const title = text.slice(0, 25);
    found.push(key);
    record.job(
      i % 2
        ? job({ key, title, text })
        : filtered(key, 'SALES', 'sales', { title, text }),
    );
    record.raw(key, text);
  }
  const keptMB = (heap() - before) / 1e6;
  await record.finish(summary({ found }));
  const peakMB = process.resourceUsage().maxRSS / 1000;
  let lines = 0;
  for await (const chunk of createReadStream(
    join(dir, 'record-ingest/jobs.jsonl'),
    'utf8',
  ))
    lines += chunk.split('\n').length - 1;
  console.log(JSON.stringify({ peakMB, keptMB, lines }));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
