import assert from 'node:assert/strict';
import { googleDrive } from '../../src/drive/drive.ts';
import { DOC, FOLDER } from '../../src/drive/google.ts';
import type { RunLog } from '../../src/record/log.ts';

/** Made-up keys. None of them may ever appear in a log or an error. */
export const KEYS = {
  clientId: 'fake-google-id',
  clientSecret: 'fake-google-secret',
  refreshToken: 'fake-google-refresh',
};
const ACCESS = 'fake-access';

export type FakeFile = {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  appProperties: Record<string, string>;
  description?: string;
  webViewLink: string;
  trashed: boolean;
  ownedByMe: boolean;
  createdTime: string;
  html?: string;
};
export type Kind = 'token' | 'get' | 'list' | 'folder' | 'doc';
/** What to answer instead: null breaks the connection, 'lost' does the work and then breaks it, 'hang' never answers. */
type Trouble = [status: number, body: unknown] | null | 'lost' | 'hang';

const unquote = (s: string): string => s.replace(/\\([\\'])/g, '$1');
const S = "'((?:[^'\\\\]|\\\\.)*)'";

/** Only the kinds of condition Jobany uses; any other fails the test. */
const CONDITIONS: [RegExp, (f: FakeFile, a: string, b: string) => boolean][] = [
  [/trashed=false/y, (f) => !f.trashed],
  [/'me' in owners/y, (f) => f.ownedByMe],
  [new RegExp(`${S} in parents`, 'y'), (f, id) => f.parents.includes(id)],
  [new RegExp(`mimeType=${S}`, 'y'), (f, type) => f.mimeType === type],
  [new RegExp(`name=${S}`, 'y'), (f, name) => f.name === name],
  [
    new RegExp(`createdTime >= ${S}`, 'y'),
    (f, time) => Date.parse(f.createdTime) >= Date.parse(time),
  ],
  [
    new RegExp(`appProperties has \\{ key=${S} and value=${S} \\}`, 'y'),
    (f, key, value) => f.appProperties[key] === value,
  ],
];

function matcher(q: string): (f: FakeFile) => boolean {
  const tests: ((f: FakeFile) => boolean)[] = [];
  for (let at = 0; at < q.length; ) {
    if (at > 0) {
      assert.equal(q.slice(at, at + 5), ' and ', `query: ${q}`);
      at += 5;
    }
    const hit = CONDITIONS.map(([form, test]) => {
      form.lastIndex = at;
      return { m: form.exec(q), test };
    }).find(({ m }) => m);
    assert.ok(hit?.m, `query: ${q}`);
    const [all, a = '', b = ''] = hit.m;
    tests.push((f) => hit.test(f, unquote(a), unquote(b)));
    at += all.length;
  }
  return (f) => tests.every((test) => test(f));
}

/** Google Drive in memory, behind `fetch`. */
export function fakeDrive(o: { pageSize?: number; now?: () => Date } = {}) {
  const now = o.now ?? (() => new Date('2027-01-05T02:10:00Z'));
  const files: FakeFile[] = [];
  const asked: Kind[] = [];
  const queries: string[] = [];
  const lines: string[] = [];
  const waits: number[] = [];
  const wrong: unknown[] = [];
  let trouble: (
    kind: Kind,
    nth: number,
  ) => Trouble | undefined | Promise<undefined> = () => undefined;
  let signIns = 0;
  let open = 0;
  let most = 0;

  function add(meta: Partial<FakeFile> & { name: string }): FakeFile {
    const id = `made-up-${files.length + 1}`;
    const file: FakeFile = {
      id,
      mimeType: FOLDER,
      parents: [],
      appProperties: {},
      trashed: false,
      ownedByMe: true,
      webViewLink: `https://drive.example/${id}`,
      createdTime: now().toISOString(),
      ...meta,
    };
    for (const [key, value] of Object.entries(file.appProperties))
      assert.ok(Buffer.byteLength(key + value) <= 124, 'property too long');
    files.push(file);
    return file;
  }

  async function work(kind: Kind, req: Request): Promise<[number, unknown]> {
    const url = new URL(req.url);
    if (kind === 'token') {
      assert.deepEqual(
        Object.fromEntries(new URLSearchParams(await req.text())),
        {
          client_id: KEYS.clientId,
          client_secret: KEYS.clientSecret,
          refresh_token: KEYS.refreshToken,
          grant_type: 'refresh_token',
        },
      );
      return [
        200,
        { access_token: `${ACCESS}-${++signIns}`, expires_in: 3600 },
      ];
    }
    assert.match(
      req.headers.get('authorization') ?? '',
      new RegExp(`^Bearer ${ACCESS}-\\d+$`),
    );
    if (kind === 'get') {
      const id = decodeURIComponent(url.pathname.split('/').at(-1)!);
      const file = files.find((f) => f.id === id);
      return file ? [200, file] : [404, reason('notFound')];
    }
    if (kind === 'list') {
      const q = url.searchParams.get('q')!;
      queries.push(q);
      const found = files.filter(matcher(q));
      const from = Number(url.searchParams.get('pageToken') ?? 0);
      const to = from + (o.pageSize ?? 1000);
      return [
        200,
        {
          files: found.slice(from, to),
          ...(to < found.length && { nextPageToken: String(to) }),
        },
      ];
    }
    const body = await req.text();
    if (kind === 'folder') return [200, add(JSON.parse(body))];
    const boundary = /^multipart\/related; boundary=(\w+)$/.exec(
      req.headers.get('content-type') ?? '',
    )?.[1];
    assert.ok(boundary);
    const [before, meta, html, end] = body.split(`--${boundary}`);
    assert.deepEqual([before, end], ['', '--']);
    const content = (part = '', type = ''): string => {
      const start = `\r\ncontent-type: ${type}; charset=UTF-8\r\n\r\n`;
      assert.ok(part.startsWith(start) && part.endsWith('\r\n'));
      return part.slice(start.length, -2);
    };
    return [
      200,
      add({
        ...JSON.parse(content(meta, 'application/json')),
        html: content(html, 'text/html'),
      }),
    ];
  }

  function kindOf(req: Request): Kind {
    const url = new URL(req.url);
    const at = `${req.method} ${url.origin}${url.pathname}`;
    const api = 'https://www.googleapis.com';
    if (at === 'POST https://oauth2.googleapis.com/token') return 'token';
    if (at === `GET ${api}/drive/v3/files`) return 'list';
    if (at.startsWith(`GET ${api}/drive/v3/files/`)) return 'get';
    if (at === `POST ${api}/drive/v3/files`) return 'folder';
    if (at === `POST ${api}/upload/drive/v3/files`) {
      assert.equal(url.searchParams.get('uploadType'), 'multipart');
      return 'doc';
    }
    throw new Error(`unexpected request: ${at}`);
  }

  const fetchFake: typeof fetch = async (input, init) => {
    most = Math.max(most, ++open);
    try {
      const req = new Request(input, init);
      assert.ok(init?.signal, 'a request without a time limit');
      const kind = kindOf(req);
      asked.push(kind);
      const nth = asked.filter((k) => k === kind).length;
      const answer = await trouble(kind, nth);
      await new Promise((r) => setImmediate(r));
      if (answer === 'hang')
        await new Promise((_, no) => {
          const late = () => no(new Error('late'));
          // On a busy computer the limit can be over already.
          if (init.signal!.aborted) late();
          else init.signal!.addEventListener('abort', late);
        });
      const reply = Array.isArray(answer)
        ? answer
        : answer === null
          ? null
          : await work(kind, req);
      if (!reply || answer === 'lost')
        throw new TypeError(
          `fetch failed: ${Object.values(KEYS).join(' ')} ${ACCESS}-1`,
        );
      const [status, body] = reply;
      return new Response(
        typeof body === 'string' ? body : JSON.stringify(body),
        { status },
      );
    } catch (e) {
      // Jobany turns errors into "didn't answer", so a failed check is kept for `verify`.
      if (
        e instanceof assert.AssertionError ||
        /^unexpected/.test(`${(e as Error).message}`)
      )
        wrong.push(e);
      throw e;
    } finally {
      open--;
    }
  };

  const log: RunLog = {
    line: (text) => lines.push(text),
    decision: (kind, key, text) => lines.push(`${kind} ${key} ${text}`),
    pipe: () => assert.fail('not used'),
  };

  return {
    fetch: fetchFake,
    files,
    asked,
    queries,
    /** Everything logged. */
    lines,
    waits,
    add,
    most: () => most,
    count: (kind: Kind) => asked.filter((k) => k === kind).length,
    /** `nth` counts the requests of one kind from 1. Undefined answers normally, a promise once it is done. */
    fail(how: typeof trouble) {
      trouble = how;
    },
    /** As the next part of a run sees it: nothing remembered. */
    drive: (rootId = '') =>
      googleDrive({
        ...KEYS,
        rootId,
        fetch: fetchFake,
        sleep: async (ms) => {
          waits.push(ms);
        },
        now,
        log,
      }),
    /** "Job search/Jobs/2027-01/…" */
    path(id: string): string {
      const names: string[] = [];
      for (let f = files.find((x) => x.id === id); f; ) {
        names.unshift(f.name);
        const [parent] = f.parents;
        f = files.find((x) => x.id === parent);
      }
      return names.join(' / ');
    },
    /** Call at the end of a test. */
    verify() {
      assert.deepEqual(wrong, []);
      const said = lines.join('\n');
      for (const key of [...Object.values(KEYS), ACCESS])
        assert.ok(!said.includes(key), 'a key in the log');
    },
  };
}

/** The body of an error of Drive. */
export const reason = (name: string) => ({
  error: { errors: [{ reason: name }] },
});

export { DOC, FOLDER };
