import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type Path,
  parseYaml,
  YamlError,
} from '../../src/config/yaml-lines.ts';

const SOURCE = `\
top: value
nested:
  child: &a [x]
  "quoted": bar
list:
  - id: one
    label: first
  - id: two
    alias: *a
    after: 1
  -
  - [p,
     q]
`;

describe('parseYaml', () => {
  const places: [Path, number][] = [
    [[], 1],
    [['top'], 1],
    [['missing'], 1],
    [['nested', 'child', 0], 3],
    [['nested', 'quoted'], 4],
    [['nested', 'missing', 'deeper'], 2],
    [['list', 0], 6],
    [['list', 0, 'id'], 6],
    [['list', 1, 'alias', 0], 9],
    [['list', 1, 'after'], 10],
    [['list', 2], 5], // an entry with no value: the line of its list
    [['list', 3, 1], 13],
  ];
  for (const source of [SOURCE, SOURCE.replaceAll('\n', '\r\n')])
    for (const [path, line] of places)
      it(`line of [${path}] ${source === SOURCE ? '' : '(CRLF)'}`, () =>
        assert.equal(parseYaml(source).lineOf(path), line));

  it('keeps dates as text', () => {
    assert.deepEqual(parseYaml('a: 2027-01-05').data, { a: '2027-01-05' });
  });

  it('gives null for a text with nothing but comments', () => {
    for (const text of ['', '# nothing\n'])
      assert.equal(parseYaml(text).data, null);
  });

  it('names the line of a mistake', () => {
    assert.throws(
      () => parseYaml('a: 1\nb: 2\na: 3\n'),
      (e) => e instanceof YamlError && e.line === 3,
    );
  });
});
