import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { SourcesSchema } from '../../src/config/schema.ts';
import { parseYaml } from '../../src/config/yaml-lines.ts';

const FILE = new URL('../../config/defaults/sources.yml', import.meta.url);

// Every enabled employer of the old portals.yml: name, address, other fields.
const COMPANIES: [string, string, object?][] = [
  ['atmosfair', 'https://atmosfair.jobs.personio.de'],
  ['BUND', 'https://bund.jobs.personio.de'],
  ['CORRECTIV', 'https://correctiv.jobs.personio.de'],
  [
    'Democracy Reporting International',
    'https://democracy-reporting.jobs.personio.de',
  ],
  ['ECFR', 'https://ecfr.jobs.personio.de'],
  ['Reporter ohne Grenzen', 'https://reporter-ohne-grenzen.jobs.personio.de'],
  ['Falling Walls', 'https://falling-walls.jobs.personio.de'],
  ['LiveEO', 'https://liveeo-gmbh.jobs.personio.de'],
  ['share', 'https://share.recruitee.com'],
  ['Formo', 'https://formofoodsgmbh.recruitee.com'],
  ['Too Good To Go', 'https://jobs.ashbyhq.com/toogoodtogo'],
  ['Watershed', 'https://jobs.ashbyhq.com/watershed'],
  ['Ecosia', 'https://jobs.ashbyhq.com/ecosia.org'],
  ['ResearchGate', 'https://jobs.lever.co/researchgate'],
  ['juna.ai', 'https://juna-ai.jobs.personio.de'],
  ['telli', 'https://jobs.ashbyhq.com/telli'],
  ['Babbel', 'https://jobs.ashbyhq.com/babbel'],
  ['DeepL', 'https://jobs.ashbyhq.com/DeepL'],
  ['Aleph Alpha', 'https://jobs.ashbyhq.com/AlephAlpha'],
  ['New York Times', 'https://job-boards.greenhouse.io/thenewyorktimes'],
  ['N26', 'https://job-boards.greenhouse.io/n26'],
  ['Trade Republic', 'https://job-boards.greenhouse.io/traderepublicbank'],
  ['GetYourGuide', 'https://job-boards.greenhouse.io/getyourguide'],
  ['AUTO1', 'https://jobs.smartrecruiters.com/auto1'],
  ['Solaris', 'https://job-boards.greenhouse.io/solarisbank'],
  ['Forto', 'https://jobs.ashbyhq.com/forto'],
  ['Sastrify', 'https://sastrify.jobs.personio.de'],
  ['Personio', 'https://personio.jobs.personio.de'],
  ['Pitch', 'https://apply.workable.com/pitch-software'],
  ['Parloa', 'https://jobs.ashbyhq.com/parloa'],
  ['Enpal', 'https://jobs.ashbyhq.com/enpal'],
  ['Choco', 'https://jobs.ashbyhq.com/choco'],
  ['Omio', 'https://jobs.smartrecruiters.com/omio'],
  ['Contentful', 'https://job-boards.greenhouse.io/contentful'],
  ['SumUp', 'https://job-boards.greenhouse.io/sumup'],
  ['Dataiku', 'https://job-boards.greenhouse.io/dataiku'],
  ['Spotify', 'https://jobs.lever.co/spotify'],
  ['FGS Global', 'https://job-boards.greenhouse.io/fgsglobal'],
  ['BookBeat', 'https://bookbeat.teamtailor.com'],
  ['Iberdrola', 'https://iberdrola.wd3.myworkdayjobs.com/en-US/Iberdrola'],
  ['Edelman', 'https://djeholdings.wd5.myworkdayjobs.com/edelman-careers-E200'],
  [
    'RTL',
    'https://jobsearch.createyourowncareer.com/RTL',
    { provider: 'successfactors' },
  ],
  ['SoundCloud', 'https://job-boards.greenhouse.io/soundcloud71'],
  [
    'Netflix',
    'https://netflix.eightfold.ai/careers?domain=netflix.com',
    { max_pages: 50 },
  ],
];

it('config/defaults/sources.yml holds exactly the known sources', () => {
  const sources = SourcesSchema.parse(
    parseYaml(readFileSync(FILE, 'utf8')).data,
  );
  assert.equal(COMPANIES.length, 44);
  assert.deepEqual(sources, {
    linkedin: [],
    arbeitsagentur: {
      place: 'Berlin',
      radius_km: 25,
      days: 14,
      keywords: [],
      ausbildung: [],
    },
    boards: {
      arbeitnow: { max_pages: 3 },
      wttj: { wttj: { filters: 'offices.city:Berlin', max_hits: 1000 } },
      weworkremotely: true,
      remotive: true,
      workingnomads: true,
      himalayas: true,
      jobspresso: true,
    },
    companies: COMPANIES.map(([name, url, more]) => ({ name, url, ...more })),
    rss: [
      {
        name: 'Euro Remote Jobs',
        url: 'https://euroremotejobs.com/?feed=job_feed',
        location: 'Europe (Remote)',
      },
    ],
    pages: [
      {
        name: 'Vinted',
        type: 'embedded-json',
        url: 'https://careers.vinted.com/de/jobs?city%5B0%5D=Berlin&page={page}',
        max_pages: 5,
        keep_location: 'berlin|germany|deutschland|remote|europe|emea',
      },
      {
        name: 'WWF Deutschland',
        type: 'listing-jsonld',
        url: 'https://wwf.onlyfy.jobs/',
        link: '/job/',
      },
    ],
    off: [
      {
        name: 'Wikimedia Foundation',
        why: 'location is a bare Remote (mostly US); returns ~12 unrelated jobs per night. Was https://job-boards.greenhouse.io/wikimedia, api https://boards-api.greenhouse.io/v1/boards/wikimedia/jobs',
      },
      {
        name: 'ProVeg',
        why: 'https://proveg.jobs.personio.de/xml returns 404 since 2026-10-10; find the current board',
      },
      {
        name: 'adelphi',
        why: 'https://careers.adelphi.de is Personio on a custom domain; /xml returns 404, needs personio: <slug>',
      },
      {
        name: 'Berlin Startup Jobs',
        why: 'has an RSS feed; its address still has to be found and tested',
      },
    ],
  });
});
