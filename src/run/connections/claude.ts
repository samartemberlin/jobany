import { z } from 'zod';
import { type Ask, isRefusal } from './ask.ts';
import { noAnswer, refused } from './fix.ts';

const Models = z.object({ data: z.array(z.unknown()) });

/** Returns what to do, or null if all is well. Lists the models and calls none, so it costs nothing. */
export async function checkClaude(
  ask: Ask,
  secrets: Record<string, string>,
): Promise<string | null> {
  const answer = await ask('https://api.anthropic.com/v1/models', {
    headers: {
      Authorization: `Bearer ${secrets.CLAUDE_CODE_OAUTH_TOKEN}`,
      'anthropic-version': '2023-06-01',
    },
  });
  if (isRefusal(answer)) return refused('Claude');
  if (answer.status !== 200 || !Models.safeParse(answer.body).success)
    return noAnswer(answer.status);
  return null;
}
