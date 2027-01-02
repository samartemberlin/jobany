import {
  CORE_SCHEMA,
  EVENT_ID,
  getScalarValue,
  load,
  parseEvents,
  YAMLException,
} from 'js-yaml';

export type Path = (string | number)[];

/** The message is a plain sentence; `line` counts from 1. */
export class YamlError extends Error {
  readonly line: number;
  constructor(line: number, message: string) {
    super(message);
    this.line = line;
  }
}

function plainError(reason: string, line: string): string {
  if (reason.startsWith('duplicated'))
    return 'this key is there twice. Keep one of them.';
  if (/^ *\t/.test(line))
    return 'this line is indented with a tab. Use spaces.';
  return "this line can't be read. Check brackets, quotes and indentation here and in the line above.";
}

/**
 * Reads YAML. `data` is null if there is nothing but comments. `lineOf` gives the line
 * of a key or list entry, or of its nearest parent if it isn't in the text.
 */
export function parseYaml(text: string): {
  data: unknown;
  lineOf(path: Path): number;
} {
  const lines = new Map<string, number>();
  const lineOf = (path: Path): number =>
    path.length === 0
      ? 1
      : (lines.get(path.join('\0')) ?? lineOf(path.slice(0, -1)));

  try {
    const events = parseEvents(text, {});
    if (events.length === 0) return { data: null, lineOf };
    const data = load(text, { schema: CORE_SCHEMA });

    let next = 1; // events[0] opens the document
    const atEnd = () => events[next].type === EVENT_ID.POP;
    const record = (path: Path) => {
      const e = events[next];
      let offset = -1;
      if (e.type === EVENT_ID.SCALAR) offset = e.valueStart;
      else if (e.type === EVENT_ID.ALIAS) offset = e.anchorStart;
      else if ('start' in e) offset = e.start;
      // An entry with no value has no place of its own.
      if (offset >= 0)
        lines.set(path.join('\0'), text.slice(0, offset).split('\n').length);
    };
    const walk = (path: Path): void => {
      const e = events[next++];
      if (e.type === EVENT_ID.MAPPING) {
        while (!atEnd()) {
          const key = events[next];
          const name =
            key.type === EVENT_ID.SCALAR ? getScalarValue(text, key) : '';
          record([...path, name]);
          next++;
          walk([...path, name]);
        }
        next++;
      } else if (e.type === EVENT_ID.SEQUENCE) {
        for (let i = 0; !atEnd(); i++) {
          record([...path, i]);
          walk([...path, i]);
        }
        next++;
      }
    };
    walk([]);
    return { data, lineOf };
  } catch (e) {
    if (!(e instanceof YAMLException)) throw e;
    const line = e.mark?.line ?? 0;
    throw new YamlError(
      line + 1,
      plainError(e.reason, text.split('\n')[line] ?? ''),
    );
  }
}
