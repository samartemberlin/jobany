// Takes keys and tokens out of everything that is saved or printed.
/** A shorter text could be part of any word. */
export const MIN_LENGTH = 8;

const hex = (n: number, digits: number): string =>
  n
    .toString(16)
    .padStart(digits, '0')
    .replace(/[a-f]/g, (c) => `[${c}${c.toUpperCase()}]`);

/**
 * One character as it is, JSON-escaped (also twice), URL-encoded (also twice), or replaced as in a file name. Nothing
 * encodes plain letters and digits.
 */
function charPattern(char: string): string {
  if (/\w/.test(char)) return char;
  const units = Array.from({ length: char.length }, (_, i) =>
    hex(char.charCodeAt(i), 4),
  );
  const bytes = [...Buffer.from(char)].map((byte) => hex(byte, 2));
  const forms = [
    units.map((unit) => `\\\\{1,4}u${unit}`).join(''),
    bytes.map((byte) => `%(?:25){0,2}${byte}`).join(''),
  ];
  if (char === '\\') forms.unshift('\\\\{1,8}');
  if (char === '"' || char === '/') forms.push(`\\\\{1,7}${char}`);
  if (char === ' ' || char === '+') forms.push('[+-]');
  if (!/[.-]/.test(char)) forms.push('_');
  // Last, as "%" is also the start of its own "%25".
  forms.push(`[${char.replace(/[\\\]^]/g, '\\$&')}]`);
  return `(?:${forms.join('|')})`;
}

const textPattern = (text: string): string =>
  [...text].map(charPattern).join('');

/**
 * Base64 of a text depends on where the secret starts in it ("user:secret"), so there are three forms. The characters
 * at both ends mix in neighbours, so they are left out of the pattern. The one at the start stays in the text: it holds at
 * most 4 bits of the secret.
 */
function base64Patterns(secret: string): string[] {
  const bytes = Buffer.from(secret);
  const edge = '[A-Za-z0-9+/_-]?';
  return [0, 1, 2].map((before) => {
    const all = Buffer.concat([Buffer.alloc(before), bytes]);
    const from = Math.ceil((before * 8) / 6);
    const to = Math.floor((all.length * 8) / 6);
    const core = all.toString('base64').slice(from, to);
    return `${textPattern(core)}${all.length % 3 ? `${edge}(?:=|%3[Dd]){0,2}` : ''}`;
  });
}

export type Redact = (text: string) => string;

/** Throws on a secret it can't look for reliably. The message never holds the secret. */
export function createRedact(secrets: string[]): Redact {
  const values = secrets.map((secret, i) => {
    const value = secret.trim();
    if (value.length < MIN_LENGTH)
      throw new Error(
        `secret ${i + 1} of ${secrets.length} is shorter than ${MIN_LENGTH} characters`,
      );
    if (/[\r\n]/.test(value))
      throw new Error(
        `secret ${i + 1} of ${secrets.length} has several lines; give each line by itself`,
      );
    return value;
  });
  if (values.length === 0) return (text) => text;
  // The longest first, in case one secret is the start of another.
  values.sort((a, b) => b.length - a.length);
  const pattern = new RegExp(
    values.flatMap((v) => [textPattern(v), ...base64Patterns(v)]).join('|'),
    'gu',
  );
  return (text) => text.replace(pattern, '***');
}

/** The same for every text inside a value, names of fields included. Done before JSON is written, so it stays valid. */
export function redactAll<T>(value: T, redact: Redact): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return redact(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v).map(([k, entry]) => [redact(k), walk(entry)]),
      );
    return v;
  };
  return walk(value) as T;
}
