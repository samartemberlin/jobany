// Started by collect.test.ts in a process of its own: 3,000 jobs, each cut out of a page of its own.

import type { RecordWriter } from '../../src/record/record.ts';
import { collect } from '../../src/run/collect.ts';
import { config, fakeContext } from '../support/fake-llm.ts';
import { FILTERS, made, posting, scanOf } from './collect-helpers.ts';

const heap = () => {
  globalThis.gc?.();
  return process.memoryUsage().heapUsed / 1e6;
};
/** A piece of a big page, as the parsers hand it over. */
const cutOut = (text: string, page: number) =>
  Buffer.from(text.padEnd(page, ' łx')).toString().slice(0, text.length);

const jobs = Array.from({ length: 3000 }, (_, i) =>
  made(`made-up:${i}`, {
    company: cutOut(`Company number ${i} of them all`, 30_000),
  }),
);
const record = {
  log: { line() {} },
  raw() {},
  job() {},
} as unknown as RecordWriter;
let asked = 0;
let withTexts = 0;
const { passed } = await collect({
  config: { sources: config.sources, filters: FILTERS },
  known: new Set(),
  first: [],
  deadlines: { search: Date.now() + 1e6, texts: Date.now() + 2e6 },
  deps: {
    llm: fakeContext().llm,
    scan: scanOf(jobs),
    // One in ten passes, with a text of 20,000 characters.
    fetchJd: async ({ key }) => {
      if (++asked === 3000) withTexts = heap();
      return posting(
        cutOut(
          `${key.endsWith('0') ? '' : 'five years '}${'text '.repeat(4000)}`,
          200_000,
        ),
      );
    },
  },
  record,
});
const n = passed.length;
for (const p of passed) delete p.job.jd;
console.log(JSON.stringify({ n, withTexts, without: heap() }));
