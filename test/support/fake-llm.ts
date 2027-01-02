// A stand-in for `claude -p` and the made-up config and job the scoring tests share. Nothing is ever started.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../../src/config/load.ts';
import type { Job } from '../../src/pipeline/keys.ts';
import type { ModelProcess, runClaude } from '../../src/pipeline/llm.ts';
import { scoreContext } from '../../src/pipeline/score.ts';
import { type ScoreContext, sentJob } from '../../src/score/frame.ts';

export const config = loadConfig(
  fileURLToPath(new URL('../fixtures/config', import.meta.url)),
);

/** The context of the fixture config, without the pause between calls. */
export const fakeContext = (o: Partial<ScoreContext> = {}): ScoreContext => {
  const ctx = scoreContext(config, { CLAUDE_CODE_OAUTH_TOKEN: 'test-token' });
  return { ...ctx, llm: { ...ctx.llm, wait: async () => {} }, ...o };
};

export const fakeJob = (o: Partial<Job> = {}): Job => ({
  key: 'ashby:77',
  url: 'https://jobs.example/77',
  title: 'Event Assistant (m/w/d)',
  company: 'Example Inc.',
  location: 'New York',
  jd: 'You plan workshops.\nGute Deutschkenntnisse in Wort\nund Schrift. Führerschein Klasse B.',
  ...o,
});

/** The made-up job as the model sees it. */
export const fakeSent = (o: Partial<Job> = {}) => sentJob(fakeJob(o));

/** The reply of section 4.3 of the spec, as an object. */
export const fakeReply = (o: object = {}) => ({
  key: 'ashby:77',
  fit: 7,
  reason: 'events for a public employer, close to the workshop programme',
  strengths: ['ran public workshops'],
  gaps: ['most meetings are in German.'],
  assumptions: ['can work on weekends'],
  unsure: ['salary'],
  points: [
    { id: 'german_good', quote: 'gute Deutschkenntnisse in Wort und Schrift' },
  ],
  german: { level: 'b2', quote: 'gute Deutschkenntnisse' },
  other_languages: [],
  deadline: null,
  ...o,
});

/** A failed run that says no more than this. */
export const failure = (result: string): ModelProcess => ({
  code: 1,
  stderr: '',
  stdout: cliOut({ is_error: true, result }),
});

/** What the CLI prints around the model's text. */
export const cliOut = (o: object): string =>
  JSON.stringify({
    type: 'result',
    is_error: false,
    usage: {
      input_tokens: 2,
      cache_creation_input_tokens: 600,
      cache_read_input_tokens: 0,
      output_tokens: 50,
    },
    ...o,
  });

export const usageLimit: ModelProcess = {
  code: 1,
  stderr: '',
  stdout: cliOut({
    is_error: true,
    api_error_status: 429,
    result: 'Claude usage limit reached. Your limit resets at 5pm',
  }),
};
export const outage: ModelProcess = {
  code: 1,
  stderr: '',
  stdout: cliOut({ is_error: true, result: 'API Error: 529 overloaded' }),
};

type Call = {
  /** What stood in the system prompt file, and its mode and folder's mode. */
  system: string;
  modes: number[];
  /** What stood in its working directory. */
  inCwd: string[];
  key: string;
  args: string[];
  input: string;
  opts: Parameters<typeof runClaude>[2];
};

/** `answer` gives the model's text, or a whole process result for a failure. */
export function fakeClaude(
  answer: (key: string, call: number) => string | ModelProcess,
): { runImpl: typeof runClaude; calls: Call[] } {
  const calls: Call[] = [];
  const runImpl: typeof runClaude = async (args, input, opts) => {
    const key = /^key: (.*)$/m.exec(input)?.[1] ?? '';
    const file = args[args.indexOf('--system-prompt-file') + 1]!;
    calls.push({
      key,
      args,
      input,
      opts,
      system: readFileSync(file, 'utf8'),
      inCwd: readdirSync(opts.cwd),
      modes: [file, dirname(file)].map((f) => statSync(f).mode & 0o777),
    });
    const a = answer(key, calls.length);
    return typeof a === 'string'
      ? { code: 0, stderr: '', stdout: cliOut({ result: a }) }
      : a;
  };
  return { runImpl, calls };
}

export const goodAnswer = (key: string): string =>
  JSON.stringify(fakeReply({ key }));
