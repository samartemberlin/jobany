// Apprenticeships and dual-study places (Ausbildung, duales Studium) from the Bundesagentur job search.
// The career-ops provider asks for regular jobs only (angebotsart 1), so this asks the same public API for
// angebotsart 4. Rows look like the provider's (same URL, so the same key and source), so dedup,
// descriptions and liveness treat them alike.

import { emitRaw } from '../emit-raw.ts';
import type { FetchLike } from '../jd.ts';
import type { ScanRow, SourceError, SourceResult } from './types.ts';

const API_URL =
  'https://rest.arbeitsagentur.de/jobboerse/jobsuche-service/pc/v6/jobs';
const API_KEY = 'jobboerse-jobsuche'; // the public client key the arbeitsagentur.de UI uses
const DETAIL_BASE = 'https://www.arbeitsagentur.de/jobsuche/jobdetail/';
const PAGE_SIZE = 50;

type AusbildungJob = {
  referenznummer?: unknown;
  stellenangebotsTitel?: unknown;
  firma?: unknown;
  datumErsteVeroeffentlichung?: unknown;
  stellenlokationen?: Array<{ adresse?: { ort?: unknown } }>;
};

type AusbildungResponse = {
  ergebnisliste?: AusbildungJob[];
};

export function parseAusbildung(json: unknown): ScanRow[] {
  const out: ScanRow[] = [];
  for (const j of (json as AusbildungResponse)?.ergebnisliste ?? []) {
    const title = String(j?.stellenangebotsTitel ?? '').trim();
    if (!j?.referenznummer || !title) continue;
    const adresse = j.stellenlokationen?.[0]?.adresse ?? {};
    out.push({
      url: DETAIL_BASE + encodeURIComponent(String(j.referenznummer)),
      title,
      company: String(j.firma ?? '').trim(),
      location: String(adresse.ort ?? '').trim(),
      posted: /^\d{4}-\d{2}-\d{2}$/.test(
        String(j.datumErsteVeroeffentlichung ?? ''),
      )
        ? String(j.datumErsteVeroeffentlichung)
        : '',
      source: 'arbeitsagentur-api',
    });
  }
  return out;
}

const sleepMs = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

export async function fetchAusbildung(
  cfg: { place: string; radius_km: number; days: number; keywords: string[] },
  opts: {
    fetchImpl?: FetchLike;
    sleep?: (ms: number) => Promise<void>;
    log?: (msg: string) => void;
    onRaw?: (name: string, body: string) => void;
  } = {},
): Promise<SourceResult> {
  const {
    fetchImpl = fetch as FetchLike,
    sleep = sleepMs,
    log = console.error,
    onRaw,
  } = opts;
  const rows: ScanRow[] = [];
  const errors: SourceError[] = [];
  const seen = new Set<string>(); // shared: avoids duplicate rows across keywords
  for (const keyword of cfg.keywords) {
    const seenRefs = new Set<string>(); // per-keyword: detects a stuck server
    let page = 1;
    for (;;) {
      const params = new URLSearchParams({
        was: keyword,
        wo: cfg.place,
        umkreis: String(cfg.radius_km),
        angebotsart: '4',
        veroeffentlichtseit: String(cfg.days),
        size: String(PAGE_SIZE),
        page: String(page),
      });
      try {
        const res = await fetchImpl(`${API_URL}?${params}`, {
          headers: { 'X-API-Key': API_KEY, accept: 'application/json' },
          signal: AbortSignal.timeout(30000),
        });
        const body = await res.text();
        emitRaw(onRaw, log, ['ausbildung', keyword, String(page)], body);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        let json: unknown;
        try {
          json = JSON.parse(body);
        } catch {
          throw new Error('invalid JSON response');
        }
        // Use raw list length to detect end of results — parsed rows may be
        // fewer if entries lack titles, which would stop paging too early.
        const ergebnisliste =
          (json as { ergebnisliste?: AusbildungJob[] })?.ergebnisliste ?? [];
        const rawCount = ergebnisliste.length;
        // Track raw reference numbers per keyword: a full page with no new refs
        // means the server is stuck, even if all rows were already seen globally.
        let newRefs = 0;
        for (const entry of ergebnisliste) {
          const ref = String(entry?.referenznummer ?? '');
          if (ref && !seenRefs.has(ref)) {
            seenRefs.add(ref);
            newRefs++;
          }
        }
        for (const r of parseAusbildung(json)) {
          if (!seen.has(r.url)) {
            seen.add(r.url);
            rows.push(r);
          }
        }
        if (rawCount < PAGE_SIZE) break; // last page
        if (newRefs === 0) {
          // Full page but every reference number was already seen for this keyword.
          errors.push({
            company: 'Ausbildung',
            error: `"${keyword}" page ${page}: full page with no new entries`,
          });
          break;
        }
        await sleep(1000); // be polite between pages
        page++;
      } catch (e) {
        errors.push({
          company: 'Ausbildung',
          error: `"${keyword}" page ${page}: ${(e as Error).message}`,
        });
        break;
      }
    }
  }
  log(
    `ausbildung: ${rows.length} postings from ${cfg.keywords.length} keywords${errors.length ? `, ${errors.length} failed` : ''}`,
  );
  return Object.assign(rows, { errors });
}
