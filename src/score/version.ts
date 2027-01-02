import { createHash } from 'node:crypto';
import {
  buildMessages,
  POSTING_MAX,
  type ScoreContext,
  sentJob,
} from './frame.ts';

// The frame is what buildMessages adds by itself: made-up jobs with a long text and with none, a made-up point and
// no points, and nothing of the user's.
const empty = { scoring: '', about: '', points: [] };
const point = { id: 'p', label: 'l', points: 1, when: 'w' };
const job = { key: 'k', url: '', title: 't', company: 'c' };
export const FRAME = JSON.stringify([
  buildMessages(
    { ...empty, points: [point] } as unknown as ScoreContext,
    sentJob({ ...job, jd: 'x'.repeat(POSTING_MAX + 1) }),
  ),
  buildMessages(empty as unknown as ScoreContext, sentJob(job)),
]);

/** Changes with the frame, both prompts as sent, the points, the model and its effort, and with nothing else. */
export function promptVersion(ctx: ScoreContext, frame = FRAME): string {
  const { model, effort } = ctx.llm;
  const prompts = [ctx.scoring.trim(), ctx.about.trim()];
  return createHash('sha256')
    .update(JSON.stringify([frame, prompts, ctx.points, model, effort]))
    .digest('hex')
    .slice(0, 7);
}
