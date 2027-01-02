import { type Filters, FiltersSchema } from '../../src/config/schema.ts';
import { judge } from '../../src/filter/judge.ts';
import type { Job } from '../../src/pipeline/keys.ts';

/** Filters as the loader gives them, with its defaults for what is left out. */
export const filters = (data: unknown): Filters => FiltersSchema.parse(data);

export const job = (data: Partial<Job> = {}): Job => ({
  key: 'test:1',
  url: 'https://jobs.example/1',
  company: 'Acme GmbH',
  title: 'Event Manager',
  ...data,
});

/** The rule that drops the job, or null. */
export const ruleFor = (data: Partial<Job>, config: unknown): string | null =>
  judge(job(data), filters(config)).rule;
