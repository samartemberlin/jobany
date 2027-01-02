import { z } from 'zod';

// Every limit carries its own words: load.ts puts the name of the place in front of them.

// Employment type names from OLD src/compile/schema.ts.
export const EMPLOYMENT = [
  'full_time',
  'part_time',
  'contract',
  'internship',
  'temporary',
  'freelance',
] as const;

/** Ids of the built-in rules. */
export const RESERVED_IDS = ['PLACE', 'EMPLOYMENT', 'NO_WANTED_WORD'] as const;

const text = z.string().refine((s) => s.trim() !== '', 'must not be empty');
const date = z.iso.date('must be a real date such as 2027-01-31');
const webAddress = z.url({
  protocol: /^https?$/,
  error: 'must be a web address that starts with https://',
});
const whole = (min: number, max: number, words: string) =>
  z
    .number()
    .refine(
      (n) => Number.isInteger(n) && n >= min && n <= max,
      `must be ${words}`,
    );
const filled = <T extends z.ZodType>(entry: T) =>
  z.array(entry).min(1, 'must not be empty');
// Phrases are checked in rules-check.ts.
const phrases = z.array(z.string());

// ---- settings.yml -------------------------------------------------------

function isTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const positive = whole(1, Infinity, 'a whole number above 0');

export const SettingsSchema = z.strictObject({
  workspace_id: z.string().default(''),
  board_id: z.string().default(''),
  drive_root_id: z.string().default(''),
  timezone: z
    .string()
    .refine(isTimezone, 'must be a time zone such as Europe/Berlin')
    .default('Europe/Berlin'),
  min_score: whole(0, 10, 'a whole number from 0 to 10').default(3),
  scorer: z
    .strictObject({
      provider: z.enum(['claude']).default('claude'),
      model: text.default('haiku'),
    })
    .prefault({}),
  run_minutes: positive.default(240),
  archive_after_days: positive.default(30),
});

export type Settings = z.infer<typeof SettingsSchema>;

// ---- sources.yml --------------------------------------------------------

// Loose objects pass any other career-ops field on unchanged.
export const SourcesSchema = z.strictObject({
  linkedin: z
    .array(
      z.strictObject({
        location: text,
        remote: z.boolean().optional(),
        queries: filled(text),
      }),
    )
    .default([]),
  arbeitsagentur: z
    .strictObject({
      place: text,
      radius_km: whole(0, Infinity, 'a whole number, 0 or more'),
      days: positive,
      keywords: z.array(text),
      ausbildung: z.array(text).optional(),
    })
    .optional(),
  boards: z
    .record(
      z.string(),
      z.union(
        [z.boolean(), z.record(z.string(), z.unknown())],
        'must be true, false or a group of settings',
      ),
    )
    .default({}),
  companies: z
    .array(z.looseObject({ name: text, url: webAddress, why: text.optional() }))
    .default([]),
  rss: z.array(z.looseObject({ name: text, url: webAddress })).default([]),
  pages: z
    .array(
      z.strictObject({
        name: text,
        url: webAddress,
        type: z.enum(['embedded-json', 'listing-jsonld']),
        max_pages: positive.optional(),
        link: text.optional(),
        why: text.optional(),
      }),
    )
    .default([]),
  off: z.array(z.strictObject({ name: text, why: text })).default([]),
});

export type Sources = z.infer<typeof SourcesSchema>;

// ---- filters.yml --------------------------------------------------------

const DropRuleSchema = z.strictObject({
  id: z
    .string()
    .regex(
      /^[A-Z][A-Z0-9_]*$/,
      'must be capital letters, digits and _, such as STUDENT_ONLY',
    ),
  why: text,
  // Exactly one of these four. Here `employment` is the source's own wording.
  title: filled(z.string()).optional(),
  text: filled(z.string()).optional(),
  company: filled(z.string()).optional(),
  employment: filled(z.string()).optional(),
  unless: phrases.optional(),
});

export const FiltersSchema = z.strictObject({
  places: z
    .strictObject({ keep: phrases.default([]), drop: phrases.default([]) })
    .prefault({}),
  employment: z
    .strictObject({ drop: z.array(z.enum(EMPLOYMENT)).default([]) })
    .prefault({}),
  want: z
    .array(z.strictObject({ profile: text, title: filled(z.string()) }))
    .default([]),
  drop: z.array(DropRuleSchema).default([]),
});

export type Filters = z.infer<typeof FiltersSchema>;
export type DropRule = z.infer<typeof DropRuleSchema>;

// ---- points.yml ---------------------------------------------------------

const PointSchema = z.strictObject({
  id: z
    .string()
    .regex(
      /^[a-z][a-z0-9_]*$/,
      'must be small letters, digits and _, such as german_good',
    ),
  label: text.refine((s) => !/[\r\n]/.test(s), 'must be a single line'),
  points: z
    .number()
    .refine(
      (n) => Number.isInteger(n) && n !== 0,
      'must be a whole number other than 0',
    ),
  when: text,
  group: text.optional(),
  max_total: whole(0, 10, 'a whole number from 0 to 10').optional(),
});

export const PointsSchema = z.array(PointSchema);
export type Point = z.infer<typeof PointSchema>;

// ---- The header of prompts/about.md -------------------------------------

export const AboutHeaderSchema = z.strictObject({
  sources: z
    .array(z.strictObject({ doc: text, url: text, modified: date }))
    .default([]),
  checked: date.nullable().default(null),
});

type AboutHeader = z.infer<typeof AboutHeaderSchema>;

export type Config = {
  settings: Settings;
  sources: Sources;
  filters: Filters;
  points: Point[];
  prompts: {
    scoring: string;
    about: string;
    aboutSources: AboutHeader['sources'];
    aboutChecked: AboutHeader['checked'];
  };
};
