// Requests to Google Drive: sign-in, tries, and when to give up. Errors are in Jobany's own words, because an error of
// fetch can quote a token.
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { RunLog } from '../record/log.ts';
import { type Answer, askWith } from '../run/connections/ask.ts';
import { noAnswer } from '../run/connections/fix.ts';
import {
  DRIVE_403,
  DriveError,
  Token,
  TokenRefused,
} from '../run/connections/google.ts';

const FILES = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
export const FOLDER = 'application/vnd.google-apps.folder';
export const DOC = 'application/vnd.google-apps.document';

/** At most this many requests at a time. */
const SLOTS = 3;
const TIMEOUT_MS = 30_000;
/** Before the second and the third try. */
const WAITS_MS = [2_000, 15_000];
const MAX_FAILURES = 5;
const PAUSE_MINUTES = 10;
const RENEW = 'Google needs renewing: run `connect google`';

const FileSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  mimeType: z.string(),
  webViewLink: z.url({ protocol: /^https$/ }),
  trashed: z.boolean(),
  ownedByMe: z.boolean(),
  parents: z.array(z.string()).default([]),
  description: z.string().optional(),
  appProperties: z.record(z.string(), z.string()).default({}),
});
export type DriveFile = z.infer<typeof FileSchema>;
const FIELDS = Object.keys(FileSchema.shape).join();
const PageSchema = z.object({
  files: z.array(FileSchema),
  nextPageToken: z.string().optional(),
});
const TokenSchema = Token.extend({ expires_in: z.number().default(3600) });

export type NewFile = {
  name: string;
  mimeType: typeof FOLDER | typeof DOC;
  parents?: string[];
  description?: string;
  appProperties?: Record<string, string>;
};

/** A request that failed. `isTemporary`: another try may work. */
export class RequestError extends Error {
  status: number | null;
  isTemporary: boolean;
  constructor(message: string, status: number | null, isTemporary: boolean) {
    super(message);
    this.status = status;
    this.isTemporary = isTemporary;
  }
}

/** A text inside a query of Drive. */
export const quoted = (s: string): string => `'${s.replace(/[\\']/g, '\\$&')}'`;

export type GoogleOptions = {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  log: RunLog;
};

export function googleFiles(o: GoogleOptions) {
  const {
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    now = () => new Date(),
    log,
  } = o;
  const ask = askWith(o.fetch ?? fetch, TIMEOUT_MS);
  let token: { value: string; until: number } | null = null;
  let signingIn: Promise<string> | null = null;
  let mustRenew = false;
  /** In a row. From `MAX_FAILURES` on, each one starts a pause. */
  let failures = 0;
  let pause: { until: number; why: string } | null = null;
  /** Errors already counted: jobs that wait for the same folder all get the same one. */
  const counted = new WeakSet<Error>();
  /** Requests that worked, to tell a success from something remembered. */
  let answers = 0;
  let free = SLOTS;
  const waiting: (() => void)[] = [];

  /** Final: waiting doesn't help. */
  function renew(): Error {
    if (!mustRenew) log.line(`Drive: no more requests in this part. ${RENEW}`);
    mustRenew = true;
    return new Error(RENEW);
  }

  /** Throws while nothing may be asked. */
  function checkPause(): void {
    if (mustRenew) throw renew();
    if (!pause) return;
    if (now().getTime() < pause.until) throw new Error(pause.why);
    pause = null;
    log.line('Drive: the pause is over, trying again');
  }

  function countFailure(e: RequestError): void {
    // 400 and 404 of Drive are about one file; of the sign-in they are temporary.
    const isOneFile = !e.isTemporary && (e.status === 400 || e.status === 404);
    // During a pause only requests from before it can fail.
    if (isOneFile || counted.has(e) || pause) return;
    counted.add(e);
    failures++;
    if (failures < MAX_FAILURES) return;
    const why = `${failures} failures in a row, the last: ${e.message}`;
    pause = {
      until: now().getTime() + PAUSE_MINUTES * 60_000,
      why: `Drive is paused after ${why}`,
    };
    log.line(`Drive: pausing ${PAUSE_MINUTES} minutes after ${why}`);
  }

  function countSuccess(): void {
    if (failures >= MAX_FAILURES) log.line('Drive: works again');
    failures = 0;
    pause = null;
  }

  async function signIn(): Promise<string> {
    const answer = await ask('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: o.clientId,
        client_secret: o.clientSecret,
        refresh_token: o.refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    if (TokenRefused.safeParse(answer.body).success) throw renew();
    const { data } = TokenSchema.safeParse(answer.body);
    if (answer.status !== 200 || !data)
      throw new RequestError(
        `Google's sign-in ${noAnswer(answer.status)}`,
        answer.status,
        true,
      );
    // Five minutes early, so that it lasts for the request.
    const until = now().getTime() + (data.expires_in - 300) * 1000;
    token = { value: data.access_token, until };
    return token.value;
  }

  /** A token lasts an hour, a part up to four. */
  async function accessToken(): Promise<string> {
    if (token && token.until > now().getTime()) return token.value;
    signingIn ??= signIn().finally(() => {
      signingIn = null;
    });
    return signingIn;
  }

  function failure({ status: code, body }: Answer): Error {
    const reason = DriveError.safeParse(body).data?.error.errors[0]?.reason;
    if (code === 403 && reason) {
      if (reason === 'insufficientPermissions') return renew();
      if (DRIVE_403[reason])
        return new RequestError(`Drive: ${DRIVE_403[reason]}`, code, false);
    }
    const n = code ?? 0;
    const isTemporary =
      n < 400 ||
      [401, 408, 429].includes(n) ||
      n >= 500 ||
      (code === 403 && (!reason || /rateLimitExceeded$/i.test(reason)));
    const why = reason && /^\w{1,60}$/.test(reason) ? ` (${reason})` : '';
    return new RequestError(
      isTemporary
        ? `Drive ${noAnswer(code)}${why}`
        : `Drive refused the request: status ${code}${why}`,
      code,
      isTemporary,
    );
  }

  /** One request, when it is its turn. */
  async function request<T>(
    schema: z.ZodType<T>,
    url: string,
    init: RequestInit = {},
  ): Promise<T> {
    if (free > 0) free--;
    else await new Promise<void>((go) => waiting.push(go));
    try {
      checkPause();
      const value = await accessToken();
      const headers = { ...init.headers, Authorization: `Bearer ${value}` };
      const answer = await ask(url, { ...init, headers });
      const { data } = schema.safeParse(answer.body);
      if (answer.status === 200 && data !== undefined) {
        answers++;
        return data;
      }
      // The next try signs in again, unless another request already did.
      if (answer.status === 401 && token?.value === value) token = null;
      throw failure(answer);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  }

  /** Three tries. `work` gets the number of the try. */
  async function tries<T>(work: (n: number) => Promise<T>): Promise<T> {
    for (let n = 1; ; n++) {
      try {
        return await work(n);
      } catch (e) {
        if (!(e instanceof RequestError) || !e.isTemporary) throw e;
        const wait = WAITS_MS[n - 1];
        if (wait === undefined) throw e.status === 401 ? renew() : e;
        log.decision(
          'RETRY',
          'drive',
          `${e.message} Attempt ${n + 1}, waiting ${wait / 1000} s`,
        );
        await sleep(wait);
      }
    }
  }

  function page(query: string, pageToken?: string) {
    const params = new URLSearchParams({
      // Only the user's own files: others can share theirs, and all of Jobany's users have the same Google app.
      q: `${query} and trashed=false and 'me' in owners`,
      fields: `nextPageToken,files(${FIELDS})`,
      orderBy: 'createdTime',
      pageSize: '1000',
      ...(pageToken && { pageToken }),
    });
    return request(PageSchema, `${FILES}?${params}`);
  }

  return {
    /** "down" from a pause until something works again. */
    status: (): 'ok' | 'renew' | 'down' => {
      if (mustRenew) return 'renew';
      return failures >= MAX_FAILURES ? 'down' : 'ok';
    },

    get: (id: string): Promise<DriveFile> =>
      tries(() =>
        request(
          FileSchema,
          `${FILES}/${encodeURIComponent(id)}?fields=${FIELDS}`,
        ),
      ),

    /** All files that match, oldest first. */
    async list(query: string): Promise<DriveFile[]> {
      const files: DriveFile[] = [];
      let next: string | undefined;
      do {
        const found = await tries(() => page(query, next));
        files.push(...found.files);
        next = found.nextPageToken;
      } while (next);
      return files;
    },

    /** `query` finds the new file: a try without an answer may have made it, and then the next one must not. */
    create: (meta: NewFile, query: string, html?: string): Promise<DriveFile> =>
      tries(async (n) => {
        const [made] = n > 1 ? (await page(query)).files : [];
        if (made) return made;
        const json = JSON.stringify(meta);
        if (html === undefined)
          return request(FileSchema, `${FILES}?fields=${FIELDS}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json; charset=UTF-8' },
            body: json,
          });
        const boundary = randomBytes(16).toString('hex');
        const part = (type: string, body: string) =>
          `--${boundary}\r\ncontent-type: ${type}; charset=UTF-8\r\n\r\n${body}\r\n`;
        return request(
          FileSchema,
          `${UPLOAD}?uploadType=multipart&fields=${FIELDS}`,
          {
            method: 'POST',
            headers: {
              'content-type': `multipart/related; boundary=${boundary}`,
            },
            body: `${part('application/json', json)}${part('text/html', html)}--${boundary}--`,
          },
        );
      }),

    /** Runs one piece of work and never throws. */
    async attempt<T>(work: () => Promise<T>): Promise<T | { error: string }> {
      const before = answers;
      try {
        const result = await work();
        if (answers > before) countSuccess();
        return result;
      } catch (e) {
        if (e instanceof RequestError) countFailure(e);
        return { error: (e as Error).message };
      }
    },
  };
}
