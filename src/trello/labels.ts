// The labels of a job card: place, language and score.

import { prepare } from '../filter/phrases.ts';
import { isCountry } from '../filter/places.ts';
import type { Job } from '../pipeline/keys.ts';
import { plain } from '../score/plain.ts';
import type { Reply } from '../score/reply.ts';

export type Label = { name: string; color: string };

const REMOTE =
  /(?<!no )remote|home ?office|work from (?:home|anywhere)|worldwide|anywhere|\bglobal\b(?! city)/i;

/** `Remote`, and each town of `places.keep` that the job's place names, as it is written there. */
export function placeLabels(
  job: Pick<Job, 'location'>,
  keep: string[],
): Label[] {
  const location = job.location ?? '';
  // A pattern has no name to show.
  const towns = keep.filter(
    (k) => !k.startsWith('re:') && !isCountry(k) && !REMOTE.test(k),
  );
  const found = prepare(towns, 'word').filter((p) => p.find(location) !== null);
  return [
    ...found.map(({ phrase }) => ({ name: phrase.trim(), color: 'sky' })),
    ...(REMOTE.test(location) ? [{ name: 'Remote', color: 'blue' }] : []),
  ];
}

const GERMAN: Record<NonNullable<Reply['german']['level']>, Label> = {
  none: { name: 'English OK', color: 'lime' },
  a2: { name: 'German A2', color: 'yellow' },
  b1: { name: 'German B1', color: 'yellow' },
  b2: { name: 'German B2', color: 'orange' },
  c1: { name: 'German C1+', color: 'red' },
  native: { name: 'German C1+', color: 'red' },
};

/** The level of German, and one label for each other language the job asks for. */
export function languageLabels(
  reply: Pick<Reply, 'german' | 'other_languages'>,
): Label[] {
  const names = reply.other_languages
    .map(({ name }) => plain(name, 30))
    .filter(Boolean)
    .map((name) => name[0]!.toUpperCase() + name.slice(1));
  const others = [...new Set(names)].map((name) => ({
    name: `${name} needed`,
    color: 'red',
  }));
  const { level } = reply.german;
  // With another language needed, English alone is not enough.
  if (!level || (level === 'none' && others.length > 0)) return others;
  return [GERMAN[level], ...others];
}

export const scoreLabel = (score: number): Label => ({
  name: `Score ${score}`,
  color: score >= 7 ? 'green' : score >= 4 ? 'yellow' : 'red',
});
