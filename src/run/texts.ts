// Loads the postings' texts: LinkedIn's one at a time, the others next to them.
import type { FetchJdResult, fetchJd } from '../pipeline/jd.ts';
import type { Job } from '../pipeline/keys.ts';
import { giveUpAt } from './scan.ts';

/** How many postings of other sources are loaded at once. */
const OTHERS_AT_ONCE = 6;
const GRACE_MS = 10_000;

export const isLinkedin = (job: Pick<Job, 'key'>): boolean =>
  job.key.startsWith('linkedin:');

export type TextDeps = {
  /** Epoch ms. */
  deadline: number;
  log: (s: string) => void;
  onRaw?: (name: string, body: string) => void;
  fetchJd: typeof fetchJd;
  /** A request that ignores the deadline is given up this much later. */
  graceMs?: number;
};

/** Every job comes back through `onText` exactly once, with its text or the reason why there is none. */
export async function fetchTexts(
  jobs: Job[],
  deps: TextDeps,
  onText: (job: Job, found: FetchJdResult | null, error: string | null) => void,
): Promise<void> {
  const { deadline, log, onRaw, graceMs = GRACE_MS } = deps;

  async function load(job: Job): Promise<void> {
    if (Date.now() >= deadline) return onText(job, null, 'out of time');
    // fetchJd returns no reason, but what it says last is one.
    let last = 'no readable text on the page';
    let found: FetchJdResult | null = null;
    try {
      found = await giveUpAt(deadline + graceMs, () =>
        deps.fetchJd(
          { key: job.key, url: job.url },
          {
            deadline,
            onRaw,
            log: (s) => {
              last = s;
              log(s);
            },
          },
        ),
      );
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
      log(`${job.key}: posting text: ${last}`);
    }
    onText(job, found, found ? null : last);
  }

  async function lane(queue: Job[], atOnce: number): Promise<void> {
    const next = queue.values();
    const worker = async () => {
      for (const job of next) await load(job);
    };
    await Promise.all(Array.from({ length: atOnce }, worker));
  }

  await Promise.all([
    lane(jobs.filter(isLinkedin), 1),
    lane(
      jobs.filter((j) => !isLinkedin(j)),
      OTHERS_AT_ONCE,
    ),
  ]);
}
