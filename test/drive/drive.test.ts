import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DOC,
  type FakeFile,
  FOLDER,
  fakeDrive,
  reason,
} from '../support/fake-drive.ts';

const COLUMN = 'Jan 05 · 03:10';
const TITLE = 'Example — Event Assistant';
const job = (n: number | string) => ({ key: `made-up:${n}` });
const DOWN = [503, 'down'] as [number, unknown];

/** The value, or the test fails with the error. */
function ok<T>(result: T | { error: string }): T {
  if (result && typeof result === 'object' && 'error' in result)
    assert.fail(result.error);
  return result as T;
}
const errorOf = (result: unknown): string => {
  assert.ok(result && typeof result === 'object' && 'error' in result);
  return String(result.error);
};

async function withTree(o: Parameters<typeof fakeDrive>[0] = {}) {
  const fake = fakeDrive(o);
  const { rootId } = ok(await fake.drive().ensureTree());
  return { fake, rootId };
}

test('the tree is made once and found again', async () => {
  const { fake, rootId } = await withTree();
  const paths = () => fake.files.map((f) => fake.path(f.id));
  const tree = [
    'Job search',
    'Job search / Originals',
    'Job search / Base',
    'Job search / Jobs',
  ];
  assert.deepEqual(paths(), tree);
  assert.deepEqual(ok(await fake.drive().ensureTree()), { rootId });
  assert.deepEqual(ok(await fake.drive(rootId).ensureTree()), { rootId });
  assert.deepEqual(paths(), tree);
  fake.verify();
});

test('a tree made halfway is completed, and renamed folders are known', async () => {
  const { fake, rootId } = await withTree();
  fake.files.pop();
  fake.files[0]!.name = 'My jobs';
  fake.files[1]!.name = 'Old papers';
  assert.deepEqual(ok(await fake.drive().ensureTree()), { rootId });
  assert.deepEqual(
    fake.files.map((f) => f.name),
    ['My jobs', 'Old papers', 'Base', 'Jobs'],
  );
  fake.verify();
});

test('a wrong root is an error with a fix, never a new tree', async () => {
  const { fake, rootId } = await withTree();
  const root = fake.files[0]!;
  const cases: [string, Partial<FakeFile>, RegExp][] = [
    ['not-there', {}, /names no folder Jobany can see\. Put the id/],
    [fake.files[1]!.id, {}, /isn't the "Job search" folder/],
    [rootId, { ownedByMe: false }, /isn't the "Job search" folder/],
    [rootId, { trashed: true }, /in the trash of Google Drive\. Restore/],
  ];
  for (const [id, change, words] of cases) {
    const before = { ...root };
    Object.assign(root, change);
    assert.match(errorOf(await fake.drive(id).ensureTree()), words);
    assert.match(
      errorOf(await fake.drive(id).createJobFolder(job(1), COLUMN, TITLE)),
      words,
    );
    Object.assign(root, before);
  }
  assert.match(
    errorOf(await fake.drive().createJobFolder(job(1), COLUMN, TITLE)),
    /drive_root_id in settings.yml is empty\. Run the setup/,
  );
  assert.equal(fake.files.length, 4);
  fake.verify();
});

test('a job gets its folder in the month and run, once', async () => {
  const { fake, rootId } = await withTree();
  const drive = fake.drive(rootId);
  const made = ok(await drive.createJobFolder(job(1), COLUMN, 'Example — A/B'));
  assert.equal(
    fake.path(made.id),
    `Job search / Jobs / 2027-01 / ${COLUMN} / Example — A-B`,
  );
  assert.equal(made.url, `https://drive.example/${made.id}`);
  const count = fake.files.length;
  for (const again of [drive, fake.drive(rootId)]) {
    assert.deepEqual(
      ok(await again.createJobFolder(job(1), 'Jan 06 · 03:10', 'Other')),
      made,
    );
    assert.deepEqual(ok(await again.folderOf(job(1).key)), made);
  }
  assert.equal(ok(await drive.folderOf('made-up:2')), null);
  assert.equal(fake.files.length, count);
  fake.verify();
});

test('cards without a run go to Copied', async () => {
  const { fake, rootId } = await withTree();
  const made = ok(
    await fake.drive(rootId).createJobFolder(job(1), 'To apply', TITLE),
  );
  assert.equal(fake.path(made.id), `Job search / Jobs / Copied / ${TITLE}`);
  fake.verify();
});

test('many jobs at a time share one run folder, three requests at once', async () => {
  const { fake, rootId } = await withTree();
  const drive = fake.drive(rootId);
  const made = await Promise.all(
    Array.from({ length: 20 }, (_, n) =>
      drive.createJobFolder(job(n % 10), COLUMN, TITLE),
    ),
  );
  assert.equal(new Set(made.map((m) => ok(m).id)).size, 10);
  // The tree, the month, the run and the jobs.
  assert.equal(fake.files.length, 4 + 2 + 10);
  assert.equal(new Set(fake.files.map((f) => f.name)).size, 16);
  assert.equal(fake.most(), 3);
  assert.equal(fake.count('token'), 2);
  fake.verify();
});

test('an equal name of an earlier part gets the end of the key', async () => {
  const { fake, rootId } = await withTree();
  for (const key of ['made-up:111111', 'made-up:222222'])
    ok(await fake.drive(rootId).createJobFolder({ key }, COLUMN, TITLE));
  assert.deepEqual(
    fake.files.slice(-2).map((f) => f.name),
    [TITLE, `${TITLE} · 222222`],
  );
  fake.verify();
});

test('long and awkward keys are found again, and come back whole', async () => {
  const { fake, rootId } = await withTree();
  const keys = [
    `join:example:${'ü'.repeat(100)}1`,
    `join:example:${'ü'.repeat(100)}2`,
    "x' or name='",
    'back\\slash\\',
  ];
  const ids: string[] = [];
  for (const key of keys)
    ids.push(
      ok(await fake.drive(rootId).createJobFolder({ key }, COLUMN, TITLE)).id,
    );
  assert.equal(new Set(ids).size, keys.length);
  const drive = fake.drive(rootId);
  for (const [i, key] of keys.entries())
    assert.equal(ok(await drive.folderOf(key))?.id, ids[i]);
  assert.deepEqual(
    ok(await drive.foldersWithoutReview(new Date(0))),
    keys.map((key, i) => ({ key, id: ids[i] })),
  );
  // A description the user changed isn't taken for a key.
  fake.files.find((f) => f.id === ids[0])!.description = 'my note';
  assert.match(
    ok(await drive.foldersWithoutReview(new Date(0)))[0]!.key,
    /^sha256:/,
  );
  fake.verify();
});

test('folders of others and in the trash do not count', async () => {
  const { fake, rootId } = await withTree();
  const appProperties = { jobanyKey: job(1).key };
  fake.add({ name: 'shared', appProperties, ownedByMe: false });
  fake.add({ name: 'thrown away', appProperties, trashed: true });
  assert.equal(ok(await fake.drive(rootId).folderOf(job(1).key)), null);
  fake.verify();
});

test('a document becomes a Google Doc in its folder', async () => {
  const { fake, rootId } = await withTree();
  const drive = fake.drive(rootId);
  const { id } = ok(await drive.createJobFolder(job(1), COLUMN, TITLE));
  const { url } = ok(await drive.addDoc(id, 'Job posting', '<p>für\r\n--</p>'));
  const doc = fake.files.at(-1)!;
  assert.equal(url, doc.webViewLink);
  assert.deepEqual(
    [doc.name, doc.mimeType, doc.parents, doc.html],
    ['Job posting', DOC, [id], '<p>für\r\n--</p>'],
  );
  fake.add({ name: 'Application', parents: [id] });
  assert.deepEqual(ok(await drive.docNames(id)), ['Job posting']);
  fake.verify();
});

test('folders without a review: one query with its pages', async () => {
  let now = new Date('2026-12-01T00:00:00Z');
  const fake = fakeDrive({ pageSize: 10, now: () => now });
  const folder = (n: number) =>
    fake.add({ name: 'x', appProperties: { jobanyKey: `made-up:${n}` } });
  folder(0);
  now = new Date('2027-01-05T00:00:00Z');
  fake.add({ name: 'Jan 05 · 03:10', appProperties: { jobanyFolder: 'x' } });
  for (let n = 1; n <= 30; n++) {
    const parents = [folder(n).id];
    fake.add({ name: 'Job posting', mimeType: DOC, parents });
    if (n > 2)
      fake.add({ name: 'AI review (Jan 05 03:40)', mimeType: DOC, parents });
    else fake.add({ name: 'AI review', mimeType: FOLDER, parents });
  }
  const found = ok(
    await fake.drive().foldersWithoutReview(new Date('2026-12-22T00:00:00Z')),
  );
  assert.deepEqual(
    found.map((f) => f.key),
    ['made-up:1', 'made-up:2'],
  );
  assert.equal(new Set(fake.queries).size, 1);
  assert.equal(fake.count('list'), 10);
  fake.verify();
});

test('three tries, then an error', async () => {
  for (const trouble of [
    null,
    DOWN,
    [429, reason('rateLimitExceeded')],
    [403, reason('userRateLimitExceeded')],
    [403, '<html>firewall</html>'],
    [200, '{"files":'],
    [200, { files: [{ id: 1 }] }],
  ] as const) {
    const fake = fakeDrive();
    const drive = fake.drive();
    fake.fail((kind, n) =>
      kind === 'list' && n < 3 ? [...(trouble ?? DOWN)] : undefined,
    );
    assert.equal(ok(await drive.folderOf('a')), null);
    assert.deepEqual(fake.waits, [2000, 15_000]);
    fake.fail((kind) =>
      kind === 'list' ? (trouble === null ? null : [...trouble]) : undefined,
    );
    assert.match(
      errorOf(await drive.folderOf('a')),
      /^Drive (didn't|answered)/,
    );
    assert.equal(fake.count('list'), 6);
    assert.equal(drive.status(), 'ok');
    assert.match(fake.lines[0]!, /^RETRY drive .*Attempt 2, waiting 2 s$/);
    fake.verify();
  }
});

test('a refusal that stays is not tried again', async () => {
  for (const [status, name, words] of [
    [400, 'invalid', /status 400 \(invalid\)/],
    [403, 'accessNotConfigured', /Drive API is switched off/],
    [403, 'storageQuotaExceeded', /status 403 \(storageQuotaExceeded\)/],
    [404, 'bad\nreason', /status 404$/],
  ] as const) {
    const fake = fakeDrive();
    fake.fail((kind) => (kind === 'list' ? [status, reason(name)] : undefined));
    assert.match(errorOf(await fake.drive().folderOf('a')), words);
    assert.equal(fake.count('list'), 1);
    fake.verify();
  }
});

test('a try whose answer was lost makes nothing twice', async () => {
  const { fake, rootId } = await withTree();
  const drive = fake.drive(rootId);
  // Month, run, job and document: each is made, its answer lost, and then found.
  fake.fail((kind) =>
    kind === 'folder' || kind === 'doc' ? 'lost' : undefined,
  );
  const { id } = ok(await drive.createJobFolder(job(1), COLUMN, TITLE));
  ok(await drive.addDoc(id, 'Job posting', '<p>x</p>'));
  assert.equal(fake.files.length, 4 + 3 + 1);
  assert.deepEqual(ok(await drive.docNames(id)), ['Job posting']);
  fake.verify();
});

test('a failed folder is made next time, under its own name', async () => {
  const { fake, rootId } = await withTree();
  const drive = fake.drive(rootId);
  fake.fail((kind) => (kind === 'folder' ? DOWN : undefined));
  errorOf(await drive.createJobFolder(job(1), COLUMN, TITLE));
  fake.fail(() => undefined);
  ok(await drive.createJobFolder(job(2), COLUMN, 'Other'));
  fake.fail((kind) => (kind === 'folder' ? DOWN : undefined));
  errorOf(await drive.createJobFolder(job(1), COLUMN, TITLE));
  fake.fail(() => undefined);
  ok(await drive.createJobFolder(job(1), COLUMN, TITLE));
  assert.equal(fake.files.at(-1)!.name, TITLE);
  fake.verify();
});

/** A Drive that can be switched off, with a clock. */
async function withClock() {
  let at = Date.parse('2027-01-05T02:10:00Z');
  const { fake, rootId } = await withTree({ now: () => new Date(at) });
  const drive = fake.drive(rootId);
  return {
    fake,
    drive,
    later: (minutes: number) => {
      at += minutes * 60_000;
    },
    async fails(times: number, trouble = DOWN) {
      fake.fail((kind) => (kind === 'token' ? undefined : trouble));
      for (let i = 0; i < times; i++) errorOf(await drive.folderOf('a'));
      fake.fail(() => undefined);
    },
  };
}

test('after five failures in a row nothing is asked for ten minutes', async () => {
  const { fake, drive, later, fails } = await withClock();
  await fails(4);
  assert.equal(ok(await drive.folderOf('a')), null);
  await fails(4);
  assert.equal(drive.status(), 'ok');
  await fails(1);
  assert.equal(drive.status(), 'down');

  later(9.9);
  const before = fake.asked.length;
  for (const result of [
    await drive.ensureTree(),
    await drive.createJobFolder(job(1), COLUMN, TITLE),
    await drive.addDoc('x', 'y', 'z'),
    await drive.folderOf('a'),
    await drive.docNames('x'),
    await drive.foldersWithoutReview(new Date()),
  ])
    assert.match(
      errorOf(result),
      /^Drive is paused after 5 failures in a row, the last: Drive didn't/,
    );
  assert.equal(fake.asked.length, before);

  // One more failure is enough for the next pause.
  later(0.1);
  await fails(1);
  assert.equal(drive.status(), 'down');
  later(9.9);
  assert.match(errorOf(await drive.folderOf('a')), /paused after 6 failures/);
  // Until something works it stays "down", also when the pause is over.
  later(0.1);
  assert.equal(drive.status(), 'down');
  assert.equal(ok(await drive.folderOf('a')), null);
  assert.equal(drive.status(), 'ok');
  await fails(4);
  assert.equal(ok(await drive.folderOf('a')), null);
  assert.deepEqual(
    fake.lines
      .filter((l) => l.startsWith('Drive: '))
      .map((l) => l.replace(/, the last.*/, '')),
    [
      'Drive: pausing 10 minutes after 5 failures in a row',
      'Drive: the pause is over, trying again',
      'Drive: pausing 10 minutes after 6 failures in a row',
      'Drive: the pause is over, trying again',
      'Drive: works again',
    ],
  );
  fake.verify();
});

test('an answer from before a pause ends it', async () => {
  const { fake, drive, fails } = await withClock();
  const slow = Promise.withResolvers<undefined>();
  fake.fail((kind) => (kind === 'list' ? slow.promise : undefined));
  const early = drive.folderOf('a');
  // Making the tree took the lists before it.
  const before = fake.count('list');
  while (fake.count('list') === before)
    await new Promise((r) => setImmediate(r));
  await fails(5);
  assert.match(errorOf(await drive.folderOf('a')), /paused/);
  slow.resolve(undefined);
  assert.equal(ok(await early), null);
  assert.equal(drive.status(), 'ok');
  assert.equal(ok(await drive.folderOf('a')), null);
  fake.verify();
});

test('something remembered does not end a pause', async () => {
  const { fake, drive, fails } = await withClock();
  const made = ok(await drive.createJobFolder(job(1), COLUMN, TITLE));
  await fails(5);
  assert.deepEqual(
    ok(await drive.createJobFolder(job(1), COLUMN, TITLE)),
    made,
  );
  assert.match(errorOf(await drive.folderOf('a')), /paused/);
  fake.verify();
});

test('errors about one file do not count', async () => {
  const { fake, drive, fails } = await withClock();
  await fails(4);
  await fails(6, [404, reason('notFound')]);
  await fails(6, [400, reason('invalid')]);
  assert.equal(drive.status(), 'ok');
  // Nor are they a success.
  await fails(1);
  assert.equal(drive.status(), 'down');
  fake.verify();
});

test('a sign-in that fails with 400 for an unknown reason starts a pause', async () => {
  const fake = fakeDrive();
  const drive = fake.drive();
  fake.fail((kind) =>
    kind === 'token' ? [400, { error: 'unknown' }] : undefined,
  );
  for (let i = 0; i < 5; i++) errorOf(await drive.folderOf('a'));
  assert.equal(drive.status(), 'down');
  fake.verify();
});

test('a failure many jobs wait for counts once', async () => {
  const { fake, rootId } = await withTree();
  const drive = fake.drive(rootId);
  const six = () =>
    Promise.all(
      [1, 2, 3, 4, 5, 6].map((n) =>
        drive.createJobFolder(job(n), COLUMN, TITLE),
      ),
    );
  fake.fail((kind) => (kind === 'get' ? DOWN : undefined));
  (await six()).forEach(errorOf);
  fake.fail((kind) => (kind === 'folder' ? DOWN : undefined));
  (await six()).forEach(errorOf);
  fake.fail(() => undefined);
  assert.equal(drive.status(), 'ok');
  (await six()).forEach(ok);
  fake.verify();
});

test('a document is never made twice', async () => {
  const { fake, rootId } = await withTree();
  const drive = fake.drive(rootId);
  const { id } = ok(await drive.createJobFolder(job(1), COLUMN, TITLE));
  const made = ok(await drive.addDoc(id, 'Job posting', 'first'));
  // The next run, after a crash.
  const next = fake.drive(rootId);
  assert.deepEqual(ok(await next.addDoc(id, 'Job posting', 'second')), made);

  // Made by the third try, which then got no answer.
  fake.fail((kind, n) =>
    kind === 'doc' ? (n === 4 ? 'lost' : DOWN) : undefined,
  );
  errorOf(await drive.addDoc(id, 'AI review', 'x'));
  fake.fail(() => undefined);
  ok(await drive.addDoc(id, 'AI review', 'x'));
  // Twice at the same time.
  const both = await Promise.all([
    drive.addDoc(id, 'Letter', 'x'),
    drive.addDoc(id, 'Letter', 'x'),
  ]);
  assert.deepEqual(ok(both[0]), ok(both[1]));
  assert.deepEqual(ok(await drive.docNames(id)), [
    'Job posting',
    'AI review',
    'Letter',
  ]);
  // The same name in another folder is another document.
  const other = ok(await drive.createJobFolder(job(2), COLUMN, TITLE));
  assert.notDeepEqual(
    ok(await drive.addDoc(other.id, 'Job posting', 'x')),
    made,
  );
  fake.verify();
});

test('calls that were already waiting stop too', async () => {
  const fake = fakeDrive();
  const drive = fake.drive();
  fake.fail((kind) => (kind === 'list' ? DOWN : undefined));
  const all = await Promise.all(
    Array.from({ length: 200 }, () => drive.folderOf('a')),
  );
  all.forEach(errorOf);
  assert.equal(drive.status(), 'down');
  // Without the stop it would be 600.
  assert.ok(fake.count('list') < 500, String(fake.count('list')));
  fake.verify();
});

test('a withdrawn sign-in says what to do and stops', async () => {
  const refusals: [
    Parameters<ReturnType<typeof fakeDrive>['fail']>[0],
    number,
  ][] = [
    [
      (kind) =>
        kind === 'token' ? [400, { error: 'invalid_grant' }] : undefined,
      0,
    ],
    [(kind) => (kind === 'list' ? [401, {}] : undefined), 3],
    [
      (kind) =>
        kind === 'list' ? [403, reason('insufficientPermissions')] : undefined,
      1,
    ],
  ];
  for (const [trouble, lists] of refusals) {
    const fake = fakeDrive();
    const drive = fake.drive();
    fake.fail(trouble);
    for (let i = 0; i < 2; i++)
      assert.equal(
        errorOf(await drive.folderOf('a')),
        'Google needs renewing: run `connect google`',
      );
    assert.equal(drive.status(), 'renew');
    assert.equal(fake.count('list'), lists);
    fake.verify();
  }
});

test('a sign-in that only fails for now is tried again', async () => {
  const fake = fakeDrive();
  fake.fail((kind, n) => (kind === 'token' && n < 3 ? DOWN : undefined));
  const drive = fake.drive();
  assert.equal(ok(await drive.folderOf('a')), null);
  assert.equal(drive.status(), 'ok');
  fake.verify();
});

test('one sign-in while the token is good, a new one when it ends', async () => {
  let now = new Date('2027-01-05T02:00:00Z');
  const fake = fakeDrive({ now: () => now });
  const drive = fake.drive();
  const ask = () => Promise.all([1, 2, 3].map(() => drive.folderOf('a')));
  await ask();
  now = new Date('2027-01-05T02:54:00Z');
  await ask();
  assert.equal(fake.count('token'), 1);
  now = new Date('2027-01-05T02:56:00Z');
  await ask();
  assert.equal(fake.count('token'), 2);
  // Refused before its time.
  fake.fail((kind, n) => (kind === 'list' && n === 10 ? [401, {}] : undefined));
  assert.equal(ok(await drive.folderOf('a')), null);
  assert.equal(fake.count('token'), 3);
  fake.verify();
});

test('a request without an answer ends after 30 seconds', async (t) => {
  const limits: number[] = [];
  const real = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    limits.push(ms);
    return real.call(AbortSignal, 5);
  });
  const fake = fakeDrive();
  fake.fail((kind) => (kind === 'list' ? 'hang' : undefined));
  assert.match(errorOf(await fake.drive().folderOf('a')), /didn't answer/);
  assert.deepEqual(new Set(limits), new Set([30_000]));
  assert.equal(fake.count('list'), 3);
  fake.verify();
});
