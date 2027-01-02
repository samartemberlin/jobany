// Runs career-ops' scan.mjs as a child process with a throwaway data folder and reads what it found.
import { type ChildProcess, spawn } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dump } from 'js-yaml';
import { careerOpsEnv, type ParentEnv } from '../pipeline/career-ops-env.ts';
import { emitRaw } from '../pipeline/emit-raw.ts';
import type {
  ScanRow,
  SourceError,
  SourceResult,
} from '../pipeline/sources/types.ts';
import type { Portals } from './sources-plan.ts';

const ROOT = join(import.meta.dirname, '../..');
export const TMP_PREFIX = 'jobany-scan-';

/** The JSON line career-ops ends with. */
type Receipt = {
  found: number;
  added: number;
  duplicates: number;
  filtered: number;
  skipped: number;
  errors: SourceError[];
  unverified_zero: string[];
};

type Ended = {
  code: number | null;
  stdout: string;
  stderr: string;
  stopped: boolean;
};

/** The child leads its own process group, so its children are stopped with it. */
function killGroup(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // Nothing of the group is left.
  }
}

function runScan(
  cwd: string,
  env: Record<string, string>,
  deadline: number,
): Promise<Ended> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['scan.mjs', '--json', '--quiet'], {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const ended: Ended = { code: null, stdout: '', stderr: '', stopped: false };
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      ended.stdout += d;
    });
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      ended.stderr += d;
    });
    const timer = setTimeout(() => {
      ended.stopped = true;
      killGroup(child);
      // 'close' waits for the pipes, and a process that left the group could still hold them.
      child.stdout.destroy();
      child.stderr.destroy();
    }, deadline - Date.now());
    // A child left behind would hold the pipes open as well.
    child.on('exit', () => killGroup(child));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ...ended, code });
    });
  });
}

function parseReceipt(stdout: string): Receipt | null {
  const line = stdout
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .pop();
  try {
    return line ? (JSON.parse(line) as Receipt) : null;
  } catch {
    return null;
  }
}

const read = (file: string): string =>
  existsSync(file) ? readFileSync(file, 'utf8') : '';

/** career-ops writes ' before a cell that a spreadsheet would run as a formula. */
const cell = (s = ''): string => s.replace(/^'(?='*[=+\-@])/, '');

/** Complete lines only: a stopped scan can leave half a line behind. */
function parseHistory(text: string): ScanRow[] {
  return text
    .split('\n')
    .slice(0, -1)
    .map((line) => line.split('\t').map(cell))
    .filter((c) => c[5] === 'added')
    .map((c) => ({
      url: c[0] ?? '',
      source: c[2] ?? '',
      title: c[3] ?? '',
      company: c[4] ?? '',
      ...(c[6] ? { location: c[6] } : {}),
      ...(c[8] ? { posted: c[8] } : {}),
    }));
}

/** Entries career-ops passes over in silence, because no provider of its own knows their address. */
function notSearched(
  portals: Portals,
  receipt: Receipt,
  health: string,
): SourceError[] {
  if (!receipt.skipped) return [];
  const known = new Set([
    ...health.split('\n').map((line) => line.split('\t')[1]),
    ...receipt.errors.map((e) => e.company),
  ]);
  const errors = [...portals.tracked_companies, ...portals.job_boards]
    .filter((e) => e.enabled !== false && !known.has(e.name))
    .map((e) => ({
      company: e.name,
      error: 'not searched: career-ops cannot read this address',
    }));
  // Two entries with one name can hide each other.
  const unnamed = receipt.skipped - errors.length;
  if (unnamed > 0) {
    errors.push({
      company: 'career-ops',
      error: `${unnamed} more entries not searched, names unknown`,
    });
  }
  return errors;
}

/** What career-ops found but didn't hand over, by reason. */
function logLeftOut(r: Receipt, log: (s: string) => void): void {
  const reasons = {
    'same link twice': r.duplicates,
    "career-ops' own filters": r.filtered,
    'lost to an error': r.found - r.added - r.duplicates - r.filtered,
  };
  const left = Object.entries(reasons)
    .filter(([, n]) => n > 0)
    .map(([reason, n]) => `${n} ${reason}`);
  log(
    `career-ops: found ${r.found}, handed over ${r.added}, left out: ${left.join(', ') || 'none'}`,
  );
}

/** Never throws for a scan that fails or is stopped: what it wrote until then counts, and the failure is an error entry. */
export async function runCareerOps(
  portals: Portals,
  o: {
    deadline: number;
    log: (s: string) => void;
    onRaw?: (name: string, body: string) => void;
    dir?: string;
    env?: ParentEnv;
  },
): Promise<SourceResult> {
  const { deadline, log, onRaw, dir = join(ROOT, 'career-ops') } = o;
  if (Date.now() >= deadline) throw new Error('not started: no time left');

  const tmp = mkdtempSync(join(tmpdir(), TMP_PREFIX));
  try {
    const portalsFile = join(tmp, 'portals.yml');
    const historyFile = join(tmp, 'scan-history.tsv');
    writeFileSync(portalsFile, dump(portals));
    const env = careerOpsEnv(o.env ?? process.env, {
      CAREER_OPS_DATA_DIR: tmp,
      CAREER_OPS_PORTALS: portalsFile,
      CAREER_OPS_SCAN_HISTORY: historyFile,
      CAREER_OPS_PIPELINE: join(tmp, 'pipeline.md'),
    });

    const ended = await runScan(dir, env, deadline);
    const history = read(historyFile);
    for (const [name, body] of [
      ['scan-history.tsv', history],
      ['receipt.json', ended.stdout],
      ['stderr.txt', ended.stderr],
    ] as const) {
      if (body) emitRaw(onRaw, log, ['career-ops', name], body);
    }
    const cutShort: SourceError[] = [];
    for (const line of ended.stderr.split('\n')) {
      const cut = /^⚠️ {2}(workday|eightfold): (.*)/u.exec(line);
      if (cut) cutShort.push({ company: cut[1]!, error: cut[2]! });
      // Hints, and employers that came back empty.
      else if (/^(⚠|🟡)/u.test(line)) log(`career-ops: ${line}`);
    }

    const rows = parseHistory(history);
    const receipt = parseReceipt(ended.stdout);
    const finished = !ended.stopped && (ended.code === 0 || ended.code === 2);
    if (!receipt || !finished) {
      const why = ended.stopped
        ? 'stopped at the deadline'
        : `failed (exit ${ended.code}): ${ended.stderr.trim().split('\n').slice(-3).join(' | ')}`;
      const error = `${why}; ${rows.length} jobs kept`;
      return Object.assign(rows, {
        errors: [...cutShort, { company: 'career-ops', error }],
      });
    }
    logLeftOut(receipt, log);
    return Object.assign(rows, {
      errors: [
        ...receipt.errors,
        ...cutShort,
        ...notSearched(
          portals,
          receipt,
          read(join(tmp, 'data/portal-health.tsv')),
        ),
        ...receipt.unverified_zero.map((company) => ({
          company,
          error: 'no jobs, and no request succeeded',
        })),
      ],
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
}
