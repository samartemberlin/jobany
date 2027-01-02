// Stands in for career-ops' scan.mjs: same files, same receipt, same exit codes. A word in portals.yml picks what it does.
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const env = process.env;
const portals = readFileSync(env.CAREER_OPS_PORTALS, 'utf8');
const does = (word) => portals.includes(word);

const row = (url, title, status = 'added') =>
  [url, '2024-11-10', 'greenhouse-api', title, 'Acme Robotics', status, 'Berlin', '', '2024-11-08', '', '', 'acme robotics', '', ''].join('\t');
const write = (...lines) => appendFileSync(env.CAREER_OPS_SCAN_HISTORY, lines.join('\n') + '\n');
const receipt = (o = {}) =>
  process.stdout.write(JSON.stringify({
    version: 'careerops.scan.receipt@1', found: 2, added: 1, duplicates: 1, filtered: 0, skipped: 0, errors: [], unverified_zero: [], ...o,
  }) + '\n');

write('url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation\tfingerprint\tposted_at');
if (does('FAKE_CRASH')) {
  write(row('https://boards.greenhouse.io/acme/jobs/111', 'Data Analyst'));
  console.error('⚠️  workday: Known truncated\nFatal: boom');
  process.exitCode = 1;
} else if (does('FAKE_HANG')) {
  // Both hold the pipes open; their process ids travel as titles.
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
  write(row('https://jobs.example/parent', String(process.pid)), row('https://jobs.example/child', String(child.pid)));
  appendFileSync(env.CAREER_OPS_SCAN_HISTORY, row('https://jobs.example/half', 'Half').slice(0, 80));
  process.stdout.write('half a receipt');
  setInterval(() => {}, 1000);
} else if (does('FAKE_ENV')) {
  receipt({ errors: [{ company: 'env', error: JSON.stringify(env) }] });
} else if (does('FAKE_SILENT')) {
  mkdirSync(join(env.CAREER_OPS_DATA_DIR, 'data'));
  appendFileSync(join(env.CAREER_OPS_DATA_DIR, 'data/portal-health.tsv'), 'timestamp\tcompany\tstatus\n2024\tKnown\treachable\n');
  console.error('⚠️  workday: Known truncated at max_pages=1 (20 of 90 jobs)\n⚠️  eightfold: Known stopped early\n⚠️  a hint about workday: nothing\n🟡 1 target(s) live but empty: Empty\n  + Acme | a job');
  receipt({ found: 9, duplicates: 3, filtered: 2, skipped: does('FAKE_TWICE') ? 3 : 1, unverified_zero: ['Zero'] });
} else {
  write(
    row('https://boards.greenhouse.io/acme/jobs/111', 'Data Analyst'),
    row('https://boards.greenhouse.io/acme/jobs/112', "'-Analyst"),
    row('https://boards.greenhouse.io/acme/jobs/222', 'Old Role', 'skipped_dup'),
  );
  receipt({ errors: [{ company: 'Gone GmbH', error: 'HTTP 404' }] });
  process.exitCode = 2;
}
