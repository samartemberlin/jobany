import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { z } from 'zod';
import { findInAbout } from './privacy.ts';
import {
  checkFilters,
  checkPoints,
  nameOf,
  type Problem,
  valueAt,
} from './rules-check.ts';
import {
  AboutHeaderSchema,
  type Config,
  FiltersSchema,
  PointsSchema,
  SettingsSchema,
  SourcesSchema,
} from './schema.ts';
import { type Path, parseYaml, YamlError } from './yaml-lines.ts';

/** `line` is the first line with a problem; the message lists all problems of the file. */
export class ConfigError extends Error {
  readonly file: string;
  readonly line: number | null;
  constructor(file: string, line: number | null, text: string) {
    super(`${file}${line === null ? '' : `:${line}`}: ${text}`);
    this.name = 'ConfigError';
    this.file = file;
    this.line = line;
  }
}

function fail(file: string, problems: { line: number; text: string }[]): never {
  // Texts quote the config. A line break in them could start a line of its own in the log.
  const [first, ...rest] = problems
    .map((p) => ({ ...p, text: p.text.replace(/\p{Cc}/gu, ' ') }))
    .toSorted((a, b) => a.line - b.line);
  const more = rest.map((p) => `\n${file}:${p.line}: ${p.text}`).join('');
  throw new ConfigError(file, first.line, first.text + more);
}

const TYPES: Record<string, string> = {
  string: 'text',
  number: 'a number',
  boolean: 'true or false',
  array: 'a list',
  object: 'a group of "key: value" lines',
  record: 'a group of "key: value" lines',
};

/** Turns an issue into plain words. Nothing of zod's own wording gets through. */
function explain(issue: z.core.$ZodIssue, data: unknown): Problem[] {
  const path = issue.path as Path;
  const name = nameOf(data, path);
  if (issue.code === 'unrecognized_keys')
    return issue.keys.map((key) => ({
      path: [...path, key],
      text: `unknown key ${JSON.stringify(key)}${path.length ? ` in ${name}` : ''}.`,
    }));

  const value = valueAt(data, path);
  let text = `${name} ${issue.message}.`;
  if (value === undefined)
    text = `${nameOf(data, path.slice(0, -1))} has no "${path.at(-1)}".`;
  else if (value === null) text = `${name} has no value.`;
  else if (issue.code === 'invalid_type')
    text = `${name} must be ${TYPES[issue.expected]}.`;
  else if (issue.code === 'invalid_value')
    text = `${name} can't be ${JSON.stringify(value)}. Possible: ${issue.values.join(', ')}.`;
  return [{ path, text }];
}

function read(dir: string, file: string): string {
  try {
    return readFileSync(join(dir, file), 'utf8').replace(/\r\n?/g, '\n');
  } catch (e) {
    const missing = (e as NodeJS.ErrnoException).code === 'ENOENT';
    throw new ConfigError(
      file,
      null,
      missing ? 'file not found.' : "the file can't be read.",
    );
  }
}

/** Checks YAML text that starts after line `offset` of `file`. */
function check<T>(
  file: string,
  text: string,
  schema: z.ZodType<T>,
  moreChecks: (data: unknown) => Problem[] = () => [],
  offset = 0,
): T {
  let yaml: ReturnType<typeof parseYaml>;
  try {
    yaml = parseYaml(text);
  } catch (e) {
    if (!(e instanceof YamlError)) throw e;
    throw new ConfigError(file, e.line + offset, e.message);
  }
  const { data, lineOf } = yaml;
  if (data === null)
    throw new ConfigError(
      file,
      1 + offset,
      `this is empty. Write ${file === 'points.yml' ? '[]' : '{}'} for none.`,
    );

  const result = schema.safeParse(data);
  const problems = new Map<string, Problem>();
  for (const p of [
    ...(result.error?.issues ?? []).flatMap((issue) => explain(issue, data)),
    ...moreChecks(data),
  ]) {
    const place = p.path.join('\0');
    if (!problems.has(place)) problems.set(place, p);
  }
  if (result.success && problems.size === 0) return result.data;
  fail(
    file,
    [...problems.values()].map((p) => ({
      line: lineOf(p.path) + offset,
      text: p.text,
    })),
  );
}

function loadPrompts(dir: string): Config['prompts'] {
  const scoring = read(dir, 'prompts/scoring.md');
  if (!scoring.trim())
    throw new ConfigError('prompts/scoring.md', null, 'the file is empty.');

  const file = 'prompts/about.md';
  const lines = read(dir, file).split('\n');
  const hasHeader = lines[0].trim() === '---';
  const end = hasHeader
    ? lines.findIndex((line, i) => i > 0 && line.trim() === '---')
    : 0;
  if (end < 0)
    throw new ConfigError(
      file,
      1,
      'the header starts with --- but has no --- at its end.',
    );
  const headerText = lines.slice(1, end).join('\n');
  const header = check(
    file,
    headerText.trim() ? headerText : '{}',
    AboutHeaderSchema,
    undefined,
    1,
  );

  const bodyStart = hasHeader ? end + 1 : 0;
  const about = lines.slice(bodyStart).join('\n');
  const found = findInAbout(about);
  if (found.length > 0)
    fail(
      file,
      found.map((f) => ({ line: f.line + bodyStart, text: f.text })),
    );
  return {
    scoring,
    about,
    aboutSources: header.sources,
    aboutChecked: header.checked,
  };
}

export function loadSettings(dir: string): Config['settings'] {
  const file = 'settings.yml';
  return check(file, read(dir, file), SettingsSchema);
}

export function loadConfig(dir: string): Config {
  const load = <T>(
    file: string,
    schema: z.ZodType<T>,
    moreChecks?: (data: unknown) => Problem[],
  ): T => check(file, read(dir, file), schema, moreChecks);
  return {
    settings: loadSettings(dir),
    sources: load('sources.yml', SourcesSchema),
    filters: load('filters.yml', FiltersSchema, checkFilters),
    points: load('points.yml', PointsSchema, checkPoints),
    prompts: loadPrompts(dir),
  };
}
