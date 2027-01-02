import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fetchAusbildung,
  parseAusbildung,
} from '../../../src/pipeline/sources/ausbildung.ts';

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

test('parseAusbildung maps BA API response to ScanRow', () => {
  const rows = parseAusbildung({ ergebnisliste: [job1, job2, noRef, noTitle] });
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

test('parseAusbildung handles missing or bad data', () => {
  assert.deepEqual(parseAusbildung({}), []);
  assert.deepEqual(parseAusbildung(null), []);
  const badDate = { ...job1, datumErsteVeroeffentlichung: 'not-a-date' };
  const rows = parseAusbildung({ ergebnisliste: [badDate] });
  assert.equal(rows[0]!.posted, '');
});

test('fetchAusbildung: each keyword is a separate request; deduplicates by URL', async () => {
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
  const rows = await fetchAusbildung(
    {
      place: 'Berlin',
      radius_km: 25,
      days: 14,
      keywords: ['Buchhändler', 'Kaufmann'],
    },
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
  assert.ok(logs.some((l) => l.includes('1 postings')));
});

test('fetchAusbildung: a failing keyword is reported in errors, others succeed', async () => {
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
  const rows = await fetchAusbildung(
    {
      place: 'Berlin',
      radius_km: 25,
      days: 14,
      keywords: ['Buchhändler', 'bad', 'Kaufmann'],
    },
    { fetchImpl, log: (m) => logs.push(m) },
  );
  // 'Buchhändler' returns job2, 'bad' fails, 'Kaufmann' returns job2 → dedupe by URL → 1 row
  assert.equal(rows.length, 1);
  assert.equal(rows.errors.length, 1);
  assert.match(rows.errors[0]!.error, /bad.*HTTP 503/);
});

test('fetchAusbildung: pagination continues while pages are full, stops when page is not full', async () => {
  const makeJob = (id: number) => ({
    referenznummer: `TEST-REF-P${id}-END`,
    stellenangebotsTitel: `Job ${id}`,
    firma: 'Muster GmbH',
    datumErsteVeroeffentlichung: '2026-12-15',
    stellenlokationen: [{ adresse: { ort: 'Berlin' } }],
  });
  const pages = [
    Array.from({ length: 50 }, (_, i) => makeJob(i + 1)),
    Array.from({ length: 50 }, (_, i) => makeJob(51 + i)),
    Array.from({ length: 3 }, (_, i) => makeJob(101 + i)),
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
  const rows = await fetchAusbildung(
    { place: 'Berlin', radius_km: 25, days: 14, keywords: ['Kaufmann'] },
    { fetchImpl, log: () => {} },
  );
  // page 1: 50 full → page 2: 50 full → page 3: 3 partial → stop
  assert.equal(calls.length, 3);
  assert.ok(calls[0]!.includes('page=1'));
  assert.ok(calls[1]!.includes('page=2'));
  assert.ok(calls[2]!.includes('page=3'));
  assert.equal(rows.length, 103); // 50 + 50 + 3
  assert.equal(rows.errors.length, 0);
});

// N4: a page full of untitled entries must not stop paging (use raw count, not parsed count)
test('fetchAusbildung: a full page with all-unparseable entries continues (N4)', async () => {
  const makeJob = (id: number) => ({
    referenznummer: `TEST-${id}`,
    stellenangebotsTitel: `Job ${id}`,
    firma: 'Muster',
    datumErsteVeroeffentlichung: '2026-12-15',
    stellenlokationen: [{ adresse: { ort: 'Berlin' } }],
  });
  const badEntry = { referenznummer: 'REF-bad' }; // no title → parseAusbildung skips it
  // Page 1: 49 good + 1 bad entry (raw count = 50 = PAGE_SIZE, parsed = 49)
  // Page 2: 3 good entries (partial)
  const p1 = [
    ...Array.from({ length: 49 }, (_, i) => makeJob(i + 1)),
    badEntry,
  ];
  const p2 = Array.from({ length: 3 }, (_, i) => makeJob(100 + i));
  const calls: string[] = [];
  const rows = await fetchAusbildung(
    { place: 'Berlin', radius_km: 25, days: 14, keywords: ['test'] },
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
  // Without fix: pageRows.length=49 < 50=PAGE_SIZE → stop after page 1 (misses page 2)
  // With fix: rawCount=50 >= 50=PAGE_SIZE → continue to page 2
  assert.equal(calls.length, 2, 'should have fetched page 2');
  assert.equal(rows.length, 52); // 49 (page 1) + 3 (page 2)
  assert.equal(rows.errors.length, 0);
});

// N4: server stuck repeating a full page is detected and stopped
test('fetchAusbildung: stuck server (repeating full page) reports error and stops (N4)', async () => {
  const makeJob = (id: number) => ({
    referenznummer: `STUCK-${id}`,
    stellenangebotsTitel: `Job ${id}`,
    firma: 'Muster',
    datumErsteVeroeffentlichung: '2026-12-15',
    stellenlokationen: [{ adresse: { ort: 'Berlin' } }],
  });
  const fullPage = Array.from({ length: 50 }, (_, i) => makeJob(i + 1));
  let callCount = 0;
  const rows = await fetchAusbildung(
    { place: 'Berlin', radius_km: 25, days: 14, keywords: ['stuck'] },
    {
      fetchImpl: async () => {
        callCount++;
        // Always return the same 50 jobs → infinite without the stuck-detection fix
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
  // Page 1: 50 new entries. Page 2: 50 entries all already seen → added=0 → error + stop
  assert.equal(callCount, 2);
  assert.equal(rows.errors.length, 1);
  assert.ok(rows.errors[0]!.error.includes('no new entries'));
  assert.equal(rows.length, 50); // page 1's rows are kept
});

// N4: sleep between pages
test('fetchAusbildung: sleeps 1 s between pages (N4)', async () => {
  const makeJob = (id: number) => ({
    referenznummer: `SLEEP-${id}`,
    stellenangebotsTitel: `Job ${id}`,
    firma: 'Muster',
    datumErsteVeroeffentlichung: '2026-12-15',
    stellenlokationen: [{ adresse: { ort: 'Berlin' } }],
  });
  const sleeps: number[] = [];
  const rows = await fetchAusbildung(
    { place: 'Berlin', radius_km: 25, days: 14, keywords: ['z'] },
    {
      fetchImpl: async (u: string) => {
        const pageNum = Number(/page=(\d+)/.exec(u)?.[1] ?? '1');
        const list =
          pageNum === 1
            ? Array.from({ length: 50 }, (_, i) => makeJob(i + 1))
            : Array.from({ length: 3 }, (_, i) => makeJob(100 + i));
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
  assert.equal(rows.length, 53);
  assert.ok(
    sleeps.some((ms) => ms >= 900 && ms <= 1100),
    `expected a ~1s sleep between pages, got: ${JSON.stringify(sleeps)}`,
  );
});

test('fetchAusbildung calls onRaw with response body and ignores a throwing onRaw', async () => {
  const rawNames: string[] = [];
  const logs: string[] = [];
  const body = JSON.stringify({ ergebnisliste: [job1] });
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    text: async () => body,
  });
  await fetchAusbildung(
    { place: 'Berlin', radius_km: 25, days: 14, keywords: ['Buchhändler'] },
    {
      fetchImpl,
      onRaw: (name) => rawNames.push(name),
      log: (m) => logs.push(m),
    },
  );
  assert.equal(rawNames.length, 1);
  assert.match(rawNames[0]!, /^\d+-ausbildung-Buchh/);

  await fetchAusbildung(
    { place: 'Berlin', radius_km: 25, days: 14, keywords: ['test'] },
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
test('fetchAusbildung: two keywords with the same first 50 jobs give 80 rows with no errors (Point-2)', async () => {
  const makeJob = (id: number) => ({
    referenznummer: `OVL-${id}`,
    stellenangebotsTitel: `Overlap Job ${id}`,
    firma: 'Muster',
    datumErsteVeroeffentlichung: '2026-12-15',
    stellenlokationen: [{ adresse: { ort: 'Berlin' } }],
  });
  // Keyword 'a': page 1 returns jobs 0-49, page 2 returns []
  // Keyword 'b': page 1 returns same jobs 0-49 (overlap), page 2 returns jobs 100-129
  const pages: Record<string, Array<ReturnType<typeof makeJob>[]>> = {
    a: [Array.from({ length: 50 }, (_, i) => makeJob(i)), []],
    b: [
      Array.from({ length: 50 }, (_, i) => makeJob(i)), // same as 'a' page 1
      Array.from({ length: 30 }, (_, i) => makeJob(100 + i)),
    ],
  };
  const rows = await fetchAusbildung(
    { place: 'Berlin', radius_km: 25, days: 14, keywords: ['a', 'b'] },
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
    80,
    `expected 80 rows (50 from 'a' + 30 unique from 'b'); got ${rows.length}`,
  );
  assert.equal(
    rows.errors.length,
    0,
    `expected no errors; got ${JSON.stringify(rows.errors)}`,
  );
});
