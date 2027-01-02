// Scores jobs: asks the model, checks the reply, adds up. The caller passes only jobs that need a score and stores
// each result itself (onResult).
import type { Config } from '../config/schema.ts';
import { addUp, type Sum } from '../score/add-up.ts';
import {
  buildMessages,
  oneLine,
  type ScoreContext,
  sentJob,
} from '../score/frame.ts';
import { type DroppedPoint, parseReply, type Reply } from '../score/reply.ts';
import { promptVersion } from '../score/version.ts';
import { emitRaw } from './emit-raw.ts';
import type { Job } from './keys.ts';
import {
  type CallOpts,
  callLLM,
  type Env,
  llmConfig,
  QuotaExhausted,
} from './llm.ts';

export function scoreContext(config: Config, env: Env): ScoreContext {
  return {
    scoring: config.prompts.scoring,
    about: config.prompts.about,
    points: config.points,
    llm: llmConfig(config.settings.scorer, env),
  };
}

export type ScoreResult = {
  key: string;
  reply: Reply;
  sum: Sum;
  droppedPoints: DroppedPoint[];
  /** Where the posting was cut, null if it was sent whole. */
  cutAt: number | null;
  tokens: number;
  version: string;
  model: string;
};

export type ScoreOpts = {
  /** The day of scoring, YYYY-MM-DD: gives a deadline without a year its year. */
  today: string;
  runImpl?: CallOpts['runImpl'];
  onRaw?: (name: string, body: string) => void;
  log?: (msg: string) => void;
  /** Gets the tokens of every call, also when the job fails. */
  onTokens?: (tokens: number) => void;
};

export async function scoreJob(
  ctx: ScoreContext,
  job: Job,
  { today, runImpl, onRaw, log = console.log, onTokens }: ScoreOpts,
): Promise<ScoreResult> {
  const sent = sentJob(job);
  const { key } = sent;
  const messages = buildMessages(ctx, sent);
  const raw = (kind: string, body: string) =>
    emitRaw(onRaw, log, ['score', key, kind], body);
  raw('prompt', messages.map((m) => `[${m.role}]\n${m.content}`).join('\n\n'));
  for (const words of sent.cuts) log(`${key}: ${words}`);

  let tokens = 0;
  const ask = () =>
    callLLM(ctx.llm, messages, {
      runImpl,
      onAnswer: (stdout) => raw('answer', stdout),
      onTokens: (n) => {
        tokens += n;
        onTokens?.(n);
      },
    });
  let answer = await ask();
  let parsed: ReturnType<typeof parseReply>;
  try {
    parsed = parseReply(answer.text, sent, ctx.points, today);
  } catch (e) {
    log(`${key}: ${(e as Error).message}; asking once more`);
    answer = await ask();
    parsed = parseReply(answer.text, sent, ctx.points, today);
  }
  const { reply, droppedPoints, droppedDeadline } = parsed;
  for (const p of droppedPoints)
    log(
      `${key}: point ${oneLine(p.id, 40)} dropped, ${p.why}: "${oneLine(p.quote, 120)}"`,
    );
  if (droppedDeadline) log(`${key}: deadline dropped, ${droppedDeadline}`);
  return {
    key: job.key,
    reply,
    sum: addUp(reply.fit, reply.points, ctx.points),
    droppedPoints,
    cutAt: sent.cutAt,
    tokens,
    version: promptVersion(ctx),
    model: ctx.llm.model,
  };
}

export type ScoreAllOpts = ScoreOpts & {
  concurrency?: number;
  /** Epoch ms after which no new job is started. */
  deadline?: number;
  /**
   * Called once per scored job. If it throws, no more jobs are scored, and `scoreAll` throws the same error once the
   * calls already running are done. So an error that is only about one card must be caught in here.
   */
  onResult?: (r: ScoreResult) => Promise<void>;
  outagePauseMs?: number;
  /** Pauses in a row, without a score in between, before the run stops. */
  outagePauses?: number;
};
export type ScoreAllResult = {
  results: ScoreResult[];
  errors: { key: string; error: string }[];
  tokens: number;
  /** Why it stopped early, or null. */
  aborted: string | null;
  /** Jobs without a result or an error because it stopped early. */
  left: number;
};

/** Scores every job given. Stops cleanly when the model's limit is reached or the time is up. */
export async function scoreAll(
  ctx: ScoreContext,
  jobs: Job[],
  opts: ScoreAllOpts,
): Promise<ScoreAllResult> {
  const {
    concurrency = 3,
    deadline = Infinity,
    log = console.log,
    onResult,
    outagePauseMs = 120_000,
    outagePauses = 2,
  } = opts;
  const results: ScoreResult[] = [];
  const errors: ScoreAllResult['errors'] = [];
  let failure: { error: unknown } | null = null; // of onResult
  const fresh = [...jobs];
  const again: Job[] = []; // failed once without a clear reason; they come last
  const failedOnce = new Set<Job>();
  let tokens = 0;
  let aborted: string | null = null;
  let pauses = 0;
  let pause: Promise<void> | null = null; // shared by all workers

  function stop(why: string): void {
    if (aborted) return;
    aborted = why;
    log(`scoring stopped: ${why}`);
  }

  function startPause(why: string): void {
    pauses++;
    log(`${why}; pausing ${Math.round(outagePauseMs / 1000)} s`);
    pause = new Promise<void>((r) => setTimeout(r, outagePauseMs)).then(() => {
      pause = null;
    });
  }

  /** While calls fail, a job from the middle: if the first ones are the cause and not an outage, that one works. */
  const next = (): Job =>
    (pauses
      ? fresh.splice(Math.floor(fresh.length / 2), 1)[0]
      : fresh.shift()) ?? again.shift()!;

  function handleFailure(job: Job, e: unknown): void {
    const error = (e as Error).message;
    const isOutage = e instanceof QuotaExhausted && e.transient;
    // A job gets two attempts, and only the first says anything about an outage.
    if (isOutage && !failedOnce.has(job)) {
      const isTimeLeft = Date.now() + outagePauseMs < deadline;
      if (!pause && pauses < outagePauses && isTimeLeft) startPause(error);
      if (pause) {
        failedOnce.add(job);
        again.push(job);
        return;
      }
    }
    errors.push({ key: job.key, error });
    log(`${oneLine(job.key, 300)}: not scored: ${error}`);
    if (e instanceof QuotaExhausted && !(isOutage && failedOnce.has(job)))
      stop(error);
  }

  async function worker(): Promise<void> {
    while ((fresh.length || again.length || pause) && !aborted) {
      if (pause) {
        await pause;
        continue;
      }
      if (Date.now() > deadline) {
        stop('time budget used up');
        return;
      }
      const job = next();
      let r: ScoreResult;
      try {
        r = await scoreJob(ctx, job, {
          ...opts,
          onTokens: (n) => {
            tokens += n;
            opts.onTokens?.(n);
          },
        });
      } catch (e) {
        handleFailure(job, e);
        continue;
      }
      pauses = 0;
      try {
        await onResult?.(r);
        results.push(r);
      } catch (e) {
        // What scores are for is broken, so no more are paid for.
        failure ??= { error: e };
        stop(
          `score of ${oneLine(job.key, 300)} not stored: ${(e as Error).message}`,
        );
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, jobs.length) }, worker),
  );
  if (failure) throw (failure as { error: unknown }).error;
  return {
    results,
    errors,
    tokens,
    aborted,
    left: aborted ? jobs.length - results.length - errors.length : 0,
  };
}
