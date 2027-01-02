import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { openRecord, type Summary } from '../../src/record/record.ts';
import type { JobRow, MoveRow, ScoreRow } from '../../src/record/rows.ts';

/** Built from parts, so that key scanners don't take it for a real one. */
export const SECRET = ['not', 'a', 'real', 'key', '12345'].join('-');
/** With everything that JSON and URLs write differently. */
export const ODD_SECRET = ['fake "', 'quo/ted\\', ' +ü&', '=key%'].join('');

export const job = (o: Partial<JobRow> = {}): JobRow => ({
  key: 'ashby:77',
  url: 'https://jobs.example.com/77',
  title: 'Event Assistant',
  company: 'Example',
  location: 'Berlin',
  posted: '2027-01-01',
  deadline: null,
  source: 'ashby',
  query: null,
  text: 'You plan events.',
  employment_type: null,
  stage: 'card',
  rule: null,
  evidence: ['place "Berlin"', 'title "event"'],
  profile: 'Events',
  card_url: 'https://cards.example.com/1',
  drive_url: 'https://drive.example.com/1',
  error: null,
  ...o,
});

export const filtered = (
  key: string,
  rule: string,
  phrase: string,
  o: Partial<JobRow> = {},
): JobRow =>
  job({
    key,
    stage: 'filtered',
    rule,
    evidence: { field: 'title', phrase, matched: phrase },
    profile: null,
    card_url: null,
    drive_url: null,
    ...o,
  });

export const score = (o: Partial<ScoreRow> = {}): ScoreRow => ({
  key: 'ashby:77',
  title: 'Event Assistant',
  company: 'Example',
  url: 'https://jobs.example.com/77',
  card_url: 'https://cards.example.com/1',
  fit: 7,
  reason: 'Plans events.',
  gap: 'No German.',
  points: [{ id: 'german_good', value: -2, quote: 'gutes Deutsch' }],
  total: 5,
  minimum: 3,
  previous_score: null,
  moved_to: null,
  prompt_version: 'abc123',
  model: 'made-up-model',
  tokens: 900,
  seconds: 4,
  error: null,
  ...o,
});

export const move = (o: Partial<MoveRow> = {}): MoveRow => ({
  cardId: 'card1',
  key: 'linkedin:398',
  kind: 'out',
  from: 'Jan 01 · 03:10',
  to: 'Irrelevant',
  state: 'done',
  why: 'score 2, minimum 3',
  ...o,
});

export const summary = (o: Partial<Summary> = {}): Summary => ({
  found: [],
  seconds: {},
  retries: {},
  blocks: {},
  missed: [],
  todo: [],
  error: null,
  ...o,
});

export function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'jobany-record-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const configDir = join(root, 'config');
  mkdirSync(configDir);
  const dir = join(root, 'out');
  const printed: string[] = [];
  const open = (part = 'ingest', secrets = [SECRET, ODD_SECRET]) =>
    openRecord({
      dir,
      part,
      configDir,
      secrets,
      now: () => new Date('2027-01-02T03:12:04Z'),
      print: (line) => printed.push(line),
    });
  const read = (path: string) => readFileSync(join(dir, path), 'utf8');
  const rows = (path: string) =>
    read(path)
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  return { dir, configDir, printed, open, read, rows };
}
