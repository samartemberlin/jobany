import { z } from 'zod';
import type { Ask } from './ask.ts';
import { noAnswer, refused } from './fix.ts';

export const Token = z.object({ access_token: z.string() });
export const TokenRefused = z.object({
  error: z.enum([
    'invalid_grant',
    'invalid_client',
    'deleted_client',
    'unauthorized_client',
  ]),
});
const Files = z.object({ files: z.array(z.unknown()) });
export const DriveError = z.object({
  error: z.object({ errors: z.array(z.object({ reason: z.string() })) }),
});

/** Drive answers 403 for many reasons. Only these don't go away by waiting. */
export const DRIVE_403: Record<string, string> = {
  insufficientPermissions: refused('Google'),
  accessNotConfigured:
    "the Drive API is switched off in the Google project. Ask Jobany's owner to switch it on.",
  domainPolicy:
    "the organization of this Google account doesn't allow Jobany. Ask its administrator, or sign in with another account. Run: connect google",
};

/** Returns what to do, or null if all is well. */
export async function checkGoogle(
  ask: Ask,
  secrets: Record<string, string>,
): Promise<string | null> {
  const token = await ask('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: secrets.GOOGLE_CLIENT_ID,
      client_secret: secrets.GOOGLE_CLIENT_SECRET,
      refresh_token: secrets.GOOGLE_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  });
  if (TokenRefused.safeParse(token.body).success) return refused('Google');
  const access = Token.safeParse(token.body);
  if (token.status !== 200 || !access.success) return noAnswer(token.status);

  const { status, body } = await ask(
    'https://www.googleapis.com/drive/v3/files?pageSize=1&fields=files(id)',
    { headers: { Authorization: `Bearer ${access.data.access_token}` } },
  );
  if (status === 401) return refused('Google');
  if (status === 403) {
    const reason = DriveError.safeParse(body).data?.error.errors[0]?.reason;
    return DRIVE_403[reason ?? ''] ?? noAnswer(status);
  }
  if (status !== 200 || !Files.safeParse(body).success) return noAnswer(status);
  return null;
}
