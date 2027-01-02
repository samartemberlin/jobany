// What the filters dropped, grouped for dropped.json and for the run page.
import type { JobRow } from './rows.ts';

export type DroppedGroup = {
  rule: string;
  field: string;
  /** The phrase from filters.yml. Empty if a list was searched in vain. */
  matched: string;
  why: string | null;
  count: number;
  jobs: Pick<
    JobRow,
    'key' | 'title' | 'company' | 'location' | 'source' | 'url'
  >[];
};

/** Built-in rules have no `why` of their own. */
const IN_VAIN: Record<string, string> = {
  NO_WANTED_WORD: 'no `want` group matched the title',
  PLACE: 'not in `places.keep`',
};

export class Dropped {
  #groups = new Map<string, DroppedGroup>();

  /** Keeps what it is given: pass a row without its text. */
  add(row: JobRow, why: string | null): void {
    const { key, title, company, location, source, url } = row;
    const evidence = Array.isArray(row.evidence) ? null : row.evidence;
    const rule = row.rule ?? 'no rule';
    const field = evidence?.field ?? '';
    const matched = evidence?.phrase ?? '';
    const id = JSON.stringify([rule, field, matched]);
    let group = this.#groups.get(id);
    if (!group) {
      const reason = why ?? (matched ? null : (IN_VAIN[rule] ?? null));
      group = { rule, field, matched, why: reason, count: 0, jobs: [] };
      this.#groups.set(id, group);
    }
    group.count++;
    group.jobs.push({ key, title, company, location, source, url });
  }

  /** Most jobs first. */
  groups(): DroppedGroup[] {
    return [...this.#groups.values()].sort((a, b) => b.count - a.count);
  }
}
