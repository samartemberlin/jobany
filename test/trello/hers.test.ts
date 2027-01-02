import assert from 'node:assert/strict';
import test from 'node:test';
import { isHers, wasClosedByJobany } from '../../src/trello/hers.ts';
import { moveMarker } from '../../src/trello/markers.ts';

const run = 'Jan 05 · 03:10';
const back = 'Jan 06 · 10:00 · refilter';
const names = [run, back, 'To apply', 'Applied', 'Closed', 'Irrelevant'];
const lists = names.map((name) => ({ id: `id of ${name}`, name }));

type Event =
  | { move: [from: string, to: string] }
  | { marker: [from: string, to: string] }
  | { note: string };

/** What happened to a card, oldest first, one second apart. Jobany and the user have the same account. */
function history(...events: Event[]) {
  const at = (i: number) =>
    new Date(Date.UTC(2027, 0, 5, 3, 0, i)).toISOString();
  const all = events.map((e, i) => ({ e, id: `${i}`, at: at(i), by: 'me' }));
  return {
    createdIn: `id of ${run}`,
    comments: all
      .flatMap(({ e, ...rest }) => {
        if ('move' in e) return [];
        if ('note' in e) return [{ ...rest, text: e.note }];
        const [from, to] = e.marker;
        return [{ ...rest, text: moveMarker({ to, why: 'why', from }) }];
      })
      .reverse(),
    moves: all
      .flatMap(({ e, ...rest }) =>
        'move' in e
          ? [{ ...rest, from: `id of ${e.move[0]}`, to: `id of ${e.move[1]}` }]
          : [],
      )
      .reverse(),
  };
}
const jobany = (from: string, to: string): Event[] => [
  { move: [from, to] },
  { marker: [from, to] },
];
const user = (from: string, to: string): Event => ({ move: [from, to] });
const hers = (...events: Event[]) => isHers(history(...events), lists);

test('not hers: created and never moved, whatever was said', () => {
  assert.equal(hers(), false);
  assert.equal(hers({ note: 'jobany · score 5/10 (minimum 3)' }), false);
});

test('not hers: moved by score, cleanup or refilter', () => {
  assert.equal(hers(...jobany(run, 'Irrelevant')), false);
  assert.equal(hers(...jobany(run, 'Closed')), false);
  assert.equal(hers(...jobany('To apply', 'Closed')), false);
  assert.equal(
    hers(...jobany(run, 'Irrelevant'), ...jobany('Irrelevant', back)),
    false,
  );
  assert.equal(
    hers(user(run, 'To apply'), ...jobany('To apply', 'Closed')),
    false,
  );
});

test('not hers: comments after the marker change nothing', () => {
  assert.equal(hers(...jobany(run, 'Irrelevant'), { note: 'a pity' }), false);
});

test('hers: moved by the user, before or after Jobany', () => {
  assert.equal(hers(user(run, 'To apply')), true);
  assert.equal(hers(user(run, 'Irrelevant')), true);
  assert.equal(
    hers(...jobany(run, 'Irrelevant'), user('Irrelevant', 'To apply')),
    true,
  );
  assert.equal(
    hers(
      ...jobany(run, 'Irrelevant'),
      user('Irrelevant', 'To apply'),
      user('To apply', 'Irrelevant'),
    ),
    true,
  );
});

test('hers: the user moved it between a move of Jobany and its marker', () => {
  assert.equal(
    hers({ move: [run, 'Irrelevant'] }, user('Irrelevant', 'To apply'), {
      marker: [run, 'Irrelevant'],
    }),
    true,
  );
});

test('hers: the user brought it back and then made the same move as Jobany', () => {
  assert.equal(
    hers(
      ...jobany(run, 'Irrelevant'),
      user('Irrelevant', run),
      user(run, 'Irrelevant'),
    ),
    true,
  );
});

test('hers: the user moved it just before Jobany did', () => {
  assert.equal(
    hers(
      user(run, 'To apply'),
      { move: ['To apply', 'Irrelevant'] },
      {
        marker: [run, 'Irrelevant'],
      },
    ),
    true,
  );
});

test('hers: made outside a run column, or a copy', () => {
  for (const createdIn of ['id of To apply', 'id of unknown', null])
    assert.equal(isHers({ ...history(), createdIn }, lists), true);
});

test('hers: the marker of the last move is missing', () => {
  assert.equal(hers({ move: [run, 'Irrelevant'] }), true);
  assert.equal(
    hers(...jobany(run, 'Irrelevant'), { move: ['Irrelevant', back] }),
    true,
  );
});

test('of two markers only the newest counts', () => {
  const both = jobany(run, 'Irrelevant').concat(jobany('Irrelevant', back));
  // The older marker names the column the card is in now, the newest one doesn't.
  assert.equal(hers(...both, { marker: ['Irrelevant', 'Closed'] }), true);
  assert.equal(
    hers({ marker: [run, 'Closed'] }, ...jobany(run, 'Irrelevant')),
    false,
  );
});

test('hers: the column has another name now, or is not known', () => {
  const moved = history(...jobany(run, 'Irrelevant'));
  const renamed = lists.map((l) =>
    l.name === 'Irrelevant' ? { ...l, name: 'No' } : l,
  );
  assert.equal(isHers(moved, renamed), true);
  // Another column with the old name doesn't help.
  assert.equal(
    isHers(moved, [{ id: 'new', name: 'Irrelevant' }, ...renamed]),
    true,
  );
  assert.equal(isHers(moved, []), true);
});

test('a comment that quotes a marker is none', () => {
  const quote = moveMarker({ to: 'Irrelevant', why: 'why', from: run });
  const note = { note: `Why this?\n${quote}` };
  assert.equal(hers(user(run, 'Irrelevant'), note), true);
});

test('wasClosedByJobany: a marker to Closed, however old', () => {
  const closed = jobany(run, 'Closed');
  assert.equal(wasClosedByJobany(history(...closed)), true);
  assert.equal(
    wasClosedByJobany(
      history(...closed, user('Closed', 'To apply'), { note: 'still open' }),
    ),
    true,
  );
  assert.equal(wasClosedByJobany(history(user(run, 'Closed'))), false);
  assert.equal(wasClosedByJobany(history(...jobany(run, 'Irrelevant'))), false);
  const quote = moveMarker({ to: 'Closed', why: 'why', from: run });
  assert.equal(wasClosedByJobany(history({ note: `?\n${quote}` })), false);
});
