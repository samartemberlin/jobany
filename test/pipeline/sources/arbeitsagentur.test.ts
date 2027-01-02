import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fetchArbeitsagentur,
  parseArbeitsagentur,
} from '../../../src/pipeline/sources/arbeitsagentur.ts';

const NEAR = {
  offer: 'apprenticeships',
  place: 'Berlin',
  radius_km: 25,
  days: 14,
} as const;
const JOBS = { ...NEAR, offer: 'jobs' } as const;

const job1 = {
  referenznummer: 'REF-10000-AA1BB2CC3D-S',
  stellenangebotsTitel: 'Kauffrau/-mann für Büromanagement (Ausbildung)',
  firma: 'Muster GmbH',
  datumErsteVeroeffentlichung: '2026-12-15',
  stellenlokationen: [{ adresse: { ort: 'Berlin' } }],
};
const job2 = {
  referenznummer: 'REF-10000-AA2BB3CC4E-S',
  stellenangebotsTitel: 'Buchhändler/-in (Ausbildung)',
  firma: 'Stadtbuchhandlung Berlin',
  datumErsteVeroeffentlichung: '2026-12-20',
  stellenlokationen: [{ adresse: { ort: 'Berlin' } }],
};
const noRef = { stellenangebotsTitel: 'No ref', firma: 'X' };
const noTitle = { referenznummer: 'REF-3', firma: 'Y' };

test('parseArbeitsagentur maps BA API response to ScanRow', () => {
  const rows = parseArbeitsagentur({
    ergebnisliste: [job1, job2, noRef, noTitle],
  });
  assert.equal(rows.length, 2);
  assert.equal(
    rows[0]!.title,
    'Kauffrau/-mann für Büromanagement (Ausbildung)',
  );
  assert.equal(rows[0]!.company, 'Muster GmbH');
  assert.equal(rows[0]!.location, 'Berlin');
  assert.equal(rows[0]!.posted, '2026-12-15');
  assert.equal(rows[0]!.source, 'arbeitsagentur-api');
  assert.ok(rows[0]!.url.includes('REF-10000-AA1BB2CC3D-S'));
  assert.match(
    rows[0]!.url,
    /^https:\/\/www\.arbeitsagentur\.de\/jobsuche\/jobdetail\//,
  );
});

test('parseArbeitsagentur handles missing or bad data', () => {
  assert.deepEqual(parseArbeitsagentur({}), []);
  assert.deepEqual(parseArbeitsagentur(null), []);
  const badDate = { ...job1, datumErsteVeroeffentlichung: 'not-a-date' };
  const rows = parseArbeitsagentur({ ergebnisliste: [badDate] });
  assert.equal(rows[0]!.posted, '');
});

test('fetchArbeitsagentur: each keyword is a separate request; deduplicates by URL', async () => {
  const calls: string[] = [];
  const fetchImpl = async (u: string) => {
    calls.push(u);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ergebnisliste: [job1] }),
    };
  };
  const logs: string[] = [];
  const rows = await fetchArbeitsagentur(
    { ...NEAR, keywords: ['Buchhändler', 'Kaufmann'] },
    { fetchImpl, log: (m) => logs.push(m) },
  );
  assert.equal(calls.length, 2);
  assert.ok(calls[0]!.includes('was=Buchh%C3%A4ndler'));
  assert.ok(calls[0]!.includes('wo=Berlin'));
  assert.ok(calls[0]!.includes('umkreis=25'));
  assert.ok(calls[0]!.includes('angebotsart=4'));
  assert.ok(calls[0]!.includes('veroeffentlichtseit=14'));
  // job1 appears in both responses but is deduped
  assert.equal(rows.length, 1);
  assert.equal(rows.errors.length, 0);
  assert.ok(logs.some((l) => l.includes('1 found')));
});

test('fetchArbeitsagentur: a failing keyword is reported in errors, others succeed', async () => {
  const logs: string[] = [];
  const fetchImpl = async (u: string) => {
    if (u.includes('bad'))
      return { ok: false, status: 503, text: async () => '' };
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ergebnisliste: [job2] }),
    };
  };
  const rows = await fetchArbeitsagentur(
    { ...NEAR, keywords: ['Buchhändler', 'bad', 'Kaufmann'] },
    { fetchImpl, log: (m) => logs.push(m) },
  );
  // 'Buchhändler' returns job2, 'bad' fails, 'Kaufmann' returns job2 → dedupe by URL → 1 row
  assert.equal(rows.length, 1);
  assert.equal(rows.errors.length, 1);
  assert.match(
    rows.errors[0]!.error,
    /^apprenticeships "bad" near page 1: HTTP 503$/,
  );
});

test('fetchArbeitsagentur: pagination continues while pages are full, stops when page is not full', async () => {
  const makeJob = (id: number) => ({
    referenznummer: `TEST-REF-P${id}-END`,
    stellenangebotsTitel: `Job ${id}`,
    firma: 'Muster GmbH',
    datumErsteVeroeffentlichung: '2026-12-15',
    stellenlokationen: [{ adresse: { ort: 'Berlin' } }],
  });
  const pages = [
    Array.from({ length: 100 }, (_, i) => makeJob(i + 1)),
    Array.from({ length: 100 }, (_, i) => makeJob(101 + i)),
    Array.from({ length: 3 }, (_, i) => makeJob(201 + i)),
  ];
  const calls: string[] = [];
  const fetchImpl = async (u: string) => {
    calls.push(u);
    const pageNum = Number(/page=(\d+)/.exec(u)?.[1] ?? '1');
    const list = pages[pageNum - 1] ?? [];
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ergebnisliste: list }),
    };
  };
  const rows = await fetchArbeitsagentur(
    { ...NEAR, keywords: ['Kaufmann'] },
    { fetchImpl, log: () => {} },
  );
  // page 1: 100 full → page 2: 100 full → page 3: 3 partial → stop
  assert.equal(calls.length, 3);
  assert.ok(calls[0]!.includes('page=1'));
  assert.ok(calls[1]!.includes('page=2'));
  assert.ok(calls[2]!.includes('page=3'));
  assert.equal(rows.length, 203); // 100 + 100 + 3
  assert.equal(rows.errors.length, 0);
});

// N4: a page full of untitled entries must not stop paging (use raw count, not parsed count)
test('fetchArbeitsagentur: a full page with all-unparseable entries continues (N4)', async () => {
  const makeJob = (id: number) => ({
    referenznummer: `TEST-${id}`,
    stellenangebotsTitel: `Job ${id}`,
    firma: 'Muster',
    datumErsteVeroeffentlichung: '2026-12-15',
    stellenlokationen: [{ adresse: { ort: 'Berlin' } }],
  });
  const badEntry = { referenznummer: 'REF-bad' }; // no title → parseArbeitsagentur skips it
  // Page 1: 99 good + 1 bad entry (raw count = 100 = PAGE_SIZE, parsed = 99)
  // Page 2: 3 good entries (partial)
  const p1 = [
    ...Array.from({ length: 99 }, (_, i) => makeJob(i + 1)),
    badEntry,
  ];
  const p2 = Array.from({ length: 3 }, (_, i) => makeJob(200 + i));
  const calls: string[] = [];
  const rows = await fetchArbeitsagentur(
    { ...NEAR, keywords: ['test'] },
    {
      fetchImpl: async (u: string) => {
        calls.push(u);
        const pageNum = Number(/page=(\d+)/.exec(u)?.[1] ?? '1');
        const list = pageNum === 1 ? p1 : p2;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ergebnisliste: list }),
        };
      },
      sleep: async () => {},
      log() {},
    },
  );
  // Without fix: pageRows.length=99 < 100=PAGE_SIZE → stop after page 1 (misses page 2)
  // With fix: rawCount=100 >= 100=PAGE_SIZE → continue to page 2
  assert.equal(calls.length, 2, 'should have fetched page 2');
  assert.equal(rows.length, 102); // 99 (page 1) + 3 (page 2)
  assert.equal(rows.errors.length, 0);
});

// N4: server stuck repeating a full page is detected and stopped
test('fetchArbeitsagentur: stuck server (repeating full page) reports error and stops (N4)', async () => {
  const makeJob = (id: number) => ({
    referenznummer: `STUCK-${id}`,
    stellenangebotsTitel: `Job ${id}`,
    firma: 'Muster',
    datumErsteVeroeffentlichung: '2026-12-15',
    stellenlokationen: [{ adresse: { ort: 'Berlin' } }],
  });
  const fullPage = Array.from({ length: 100 }, (_, i) => makeJob(i + 1));
  let callCount = 0;
  const rows = await fetchArbeitsagentur(
    { ...NEAR, keywords: ['stuck'] },
    {
      fetchImpl: async () => {
        callCount++;
        if (callCount > 5) throw new Error('asked on and on');
        // Always return the same 100 jobs → infinite without the stuck-detection fix
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ergebnisliste: fullPage }),
        };
      },
      sleep: async () => {},
      log() {},
    },
  );
  // Page 1: 100 new entries. Page 2: 100 entries all already seen → added=0 → error + stop
  assert.equal(callCount, 2);
  assert.equal(rows.errors.length, 1);
  assert.ok(rows.errors[0]!.error.includes('no new entries'));
  assert.equal(rows.length, 100); // page 1's rows are kept
});

// N4: sleep between pages
test('fetchArbeitsagentur: sleeps 1 s between pages (N4)', async () => {
  const makeJob = (id: number) => ({
    referenznummer: `SLEEP-${id}`,
    stellenangebotsTitel: `Job ${id}`,
    firma: 'Muster',
    datumErsteVeroeffentlichung: '2026-12-15',
    stellenlokationen: [{ adresse: { ort: 'Berlin' } }],
  });
  const sleeps: number[] = [];
  const rows = await fetchArbeitsagentur(
    { ...NEAR, keywords: ['z'] },
    {
      fetchImpl: async (u: string) => {
        const pageNum = Number(/page=(\d+)/.exec(u)?.[1] ?? '1');
        const list =
          pageNum === 1
            ? Array.from({ length: 100 }, (_, i) => makeJob(i + 1))
            : Array.from({ length: 3 }, (_, i) => makeJob(200 + i));
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ergebnisliste: list }),
        };
      },
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      log() {},
    },
  );
  assert.equal(rows.length, 103);
  assert.ok(
    sleeps.some((ms) => ms >= 900 && ms <= 1100),
    `expected a ~1s sleep between pages, got: ${JSON.stringify(sleeps)}`,
  );
});

test('fetchArbeitsagentur calls onRaw with response body and ignores a throwing onRaw', async () => {
  const rawNames: string[] = [];
  const logs: string[] = [];
  const body = JSON.stringify({ ergebnisliste: [job1] });
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    text: async () => body,
  });
  await fetchArbeitsagentur(
    { ...NEAR, keywords: ['Buchhändler'] },
    {
      fetchImpl,
      onRaw: (name) => rawNames.push(name),
      log: (m) => logs.push(m),
    },
  );
  assert.equal(rawNames.length, 1);
  assert.match(
    rawNames[0]!,
    /^\d+-arbeitsagentur-apprenticeships-Buchh_ndler-near-1$/,
  );

  await fetchArbeitsagentur(
    { ...NEAR, keywords: ['test'] },
    {
      fetchImpl,
      onRaw: () => {
        throw new Error('raw boom');
      },
      log: (m) => logs.push(m),
    },
  );
  assert.ok(logs.some((l) => l.includes('raw boom')));
});

// Point-2: per-keyword stuck check — overlapping keywords must not trigger a false stuck error
test('fetchArbeitsagentur: two keywords with the same first 100 jobs give 130 rows with no errors (Point-2)', async () => {
  const makeJob = (id: number) => ({
    referenznummer: `OVL-${id}`,
    stellenangebotsTitel: `Overlap Job ${id}`,
    firma: 'Muster',
    datumErsteVeroeffentlichung: '2026-12-15',
    stellenlokationen: [{ adresse: { ort: 'Berlin' } }],
  });
  // Keyword 'a': page 1 returns jobs 0-99, page 2 returns []
  // Keyword 'b': page 1 returns same jobs 0-99 (overlap), page 2 returns jobs 200-229
  const pages: Record<string, Array<ReturnType<typeof makeJob>[]>> = {
    a: [Array.from({ length: 100 }, (_, i) => makeJob(i)), []],
    b: [
      Array.from({ length: 100 }, (_, i) => makeJob(i)), // same as 'a' page 1
      Array.from({ length: 30 }, (_, i) => makeJob(200 + i)),
    ],
  };
  const rows = await fetchArbeitsagentur(
    { ...NEAR, keywords: ['a', 'b'] },
    {
      fetchImpl: async (u: string) => {
        const params = new URL(u).searchParams;
        const k = params.get('was') ?? '';
        const p = Number(params.get('page') ?? '1');
        const list = pages[k]?.[p - 1] ?? [];
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ergebnisliste: list }),
        };
      },
      sleep: async () => {},
      log() {},
    },
  );
  assert.equal(
    rows.length,
    130,
    `expected 130 rows (100 from 'a' + 30 unique from 'b'); got ${rows.length}`,
  );
  assert.equal(
    rows.errors.length,
    0,
    `expected no errors; got ${JSON.stringify(rows.errors)}`,
  );
});

// ---- jobs -------------------------------------------------------------------

const posting = (ref: string, title: string, ...towns: string[]) => ({
  referenznummer: ref,
  stellenangebotsTitel: title,
  firma: 'Muster GmbH',
  stellenlokationen: towns.map((ort) => ({ adresse: { ort } })),
});

/** Answers by search words: one list of postings per page. */
async function fetchJobs(
  answers: Record<string, unknown[][]>,
  keywords = ['Büro'],
  broken = '',
) {
  const asked: URLSearchParams[] = [];
  const raw: string[] = [];
  const logs: string[] = [];
  let running = 0;
  const rows = await fetchArbeitsagentur(
    { ...JOBS, keywords },
    {
      fetchImpl: async (u: string) => {
        assert.equal(++running, 1, 'two requests at once');
        await new Promise((r) => setTimeout(r, 1));
        running--;
        const q = new URL(u).searchParams;
        asked.push(q);
        const was = q.get('was') ?? '';
        const list = answers[was]?.[Number(q.get('page')) - 1] ?? [];
        return {
          ok: was !== broken,
          status: was === broken ? 503 : 200,
          text: async () => JSON.stringify({ ergebnisliste: list }),
        };
      },
      sleep: async () => {},
      log: (m) => logs.push(m),
      onRaw: (name) => raw.push(name.replace(/^\d+-/, '')),
    },
  );
  const places = Object.fromEntries(rows.map((r) => [r.title, r.location]));
  return { rows, asked, raw, logs, places };
}

test('jobs: near the place, then nationwide with "remote" and "Homeoffice", one request at a time', async () => {
  const { asked, raw } = await fetchJobs({});
  const near = { wo: 'Berlin', umkreis: '25' };
  const all = { angebotsart: '1', veroeffentlichtseit: '14', size: '100' };
  assert.deepEqual(
    asked.map((q) => Object.fromEntries(q)),
    [
      { was: 'Büro', ...near, ...all, page: '1' },
      { was: 'Büro remote', ...all, page: '1' },
      { was: 'Büro Homeoffice', ...all, page: '1' },
    ],
  );
  assert.deepEqual(raw, [
    'arbeitsagentur-jobs-B_ro-near-1',
    'arbeitsagentur-jobs-B_ro-nationwide_remote-1',
    'arbeitsagentur-jobs-B_ro-nationwide_Homeoffice-1',
  ]);
});

test('jobs: every search reads all its pages', async () => {
  const full = (name: string) =>
    Array.from({ length: 100 }, (_, i) => posting(`${name}${i}`, 'T', 'Bonn'));
  const pages = (name: string) => [full(name), [posting(name, 'T', 'Bonn')]];
  const { rows } = await fetchJobs({
    Büro: pages('a'),
    'Büro remote': pages('b'),
    'Büro Homeoffice': pages('c'),
  });
  assert.equal(rows.length, 303);
  assert.deepEqual(rows.errors, []);
});

test('jobs: only a title that says remote marks a job from a nationwide search; all are kept', async () => {
  const titles = [
    'A (Remote)',
    'B im Homeoffice',
    'C Home Office',
    'D home-office',
    'E ortsunabhängig',
    'F deutschlandweit',
    'G Bundesweit',
  ];
  const { rows, places } = await fetchJobs({
    Büro: [[posting('near', 'Remote near', 'Berlin')]],
    'Büro remote': [titles.map((t, i) => posting(`r${i}`, t, 'Hamburg'))],
    'Büro Homeoffice': [
      [posting('h', 'Sachbearbeitung', 'Hamburg'), posting('n', 'Remote')],
    ],
  });
  assert.equal(rows.length, 10);
  for (const title of titles)
    assert.equal(places[title], 'Hamburg (Remote)', title);
  assert.equal(places.Sachbearbeitung, 'Hamburg');
  assert.equal(places.Remote, 'Remote');
  assert.equal(places['Remote near'], 'Berlin');
});

test('jobs: one found near the place gets nothing but the mark from a nationwide search', async () => {
  const { rows } = await fetchJobs({
    Büro: [[posting('1', 'Remote A', 'Berlin'), posting('2', 'B', 'Berlin')]],
    'Büro remote': [
      [posting('1', 'Remote A', 'Bonn'), posting('2', 'B', 'Bonn')],
    ],
  });
  assert.deepEqual(
    rows.map((r) => [r.title, r.location]),
    [
      ['Remote A', 'Berlin (Remote)'],
      ['B', 'Berlin'],
    ],
  );
});

test('rows carry the search word the user wrote, the first that found them', async () => {
  const rows = await fetchArbeitsagentur(
    { ...JOBS, keywords: ['Koch', 'Kellner'] },
    {
      fetchImpl: async (url) => {
        const was = new URL(url).searchParams.get('was') ?? '';
        const found = [posting('A', 'Koch'), posting(was, 'Koch remote')];
        const text = async () => JSON.stringify({ ergebnisliste: found });
        return { ok: true, status: 200, text };
      },
      sleep: async () => {},
      log() {},
    },
  );
  const words = rows.map((r) => r.query);
  assert.deepEqual(words, [
    ...Array(4).fill('Koch'),
    ...Array(3).fill('Kellner'),
  ]);
});

test('jobs: a failed search is named, the others still run', async () => {
  const { rows, asked, raw } = await fetchJobs(
    { 'Büro Homeoffice': [[posting('1', 'A', 'Bonn')]] },
    ['Büro'],
    'Büro remote',
  );
  assert.equal(asked.length, 3);
  assert.equal(raw.length, 3);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows.errors, [
    {
      company: 'Arbeitsagentur',
      error: 'jobs "Büro" nationwide remote page 1: HTTP 503',
    },
  ]);
});

test('all places of a job, each once; a country only if it is another one', () => {
  const job = posting('1', 'A', 'Berlin', 'Hamburg', 'Berlin', '');
  const abroad = {
    ...posting('2', 'B'),
    stellenlokationen: [
      { adresse: { ort: 'Bonn', land: 'DEUTSCHLAND' } },
      { adresse: { ort: 'Wien', land: 'Österreich' } },
      {},
    ],
  };
  assert.deepEqual(
    parseArbeitsagentur({ ergebnisliste: [job, abroad] }).map(
      (r) => r.location,
    ),
    ['Berlin; Hamburg', 'Bonn; Wien, Österreich'],
  );
});

test('entries without a title or number are counted in the log', async () => {
  const { logs } = await fetchJobs({
    Büro: [[noRef, noTitle, posting('1', 'A', 'Bonn')]],
  });
  assert.ok(
    logs.includes(
      'arbeitsagentur jobs: 1 found with 1 search words, 2 entries without a title or number left out, 0 errors',
    ),
    logs.join('\n'),
  );
});

test('an answer without a list is an error, unless it says that there are no hits', async () => {
  const ask = (body: object) =>
    fetchArbeitsagentur(
      { ...NEAR, offer: 'apprenticeships', keywords: ['Kaufmann'] },
      {
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify(body),
        }),
        log: () => {},
      },
    );
  assert.deepEqual((await ask({ maxErgebnisse: 0 })).errors, []);
  for (const body of [{}, { jobs: [] }, { maxErgebnisse: 12 }])
    assert.match((await ask(body)).errors[0]!.error, /unexpected answer/);
});

test('the total shows whether the list was read to its end', async () => {
  const ask = async (total: number, sizes: number[]) => {
    const { errors, length } = await fetchArbeitsagentur(
      { ...NEAR, offer: 'apprenticeships', keywords: ['Kaufmann'] },
      {
        fetchImpl: async (u: string) => {
          const page = Number(new URL(u).searchParams.get('page'));
          const size = sizes[page - 1];
          const ergebnisliste =
            size &&
            Array.from({ length: size }, (_, i) =>
              posting(`${page}-${i}`, 'Event', 'Berlin'),
            );
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({ maxErgebnisse: total, ergebnisliste }),
          };
        },
        sleep: async () => {},
        log: () => {},
      },
    );
    return [length, ...errors.map((e) => e.error)];
  };
  assert.deepEqual(await ask(103, [100, 3]), [103]);
  // After a last full page there is no list.
  assert.deepEqual(await ask(200, [100, 100]), [200]);
  assert.deepEqual(await ask(355, [100, 50]), [
    150,
    'apprenticeships "Kaufmann" near page 2: the list ends after 150 of 355 jobs',
  ]);
});
