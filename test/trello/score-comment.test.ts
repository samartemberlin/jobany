import assert from 'node:assert/strict';
import test from 'node:test';
import { scoreComment } from '../../src/score/add-up.ts';
import {
  parseScoreComment,
  parseScoreDeadline,
} from '../../src/trello/score-comment.ts';

const comment = (o: {
  total?: number;
  deadline?: string | null;
  reason?: string;
  gaps?: string[];
  at?: string;
}) =>
  scoreComment({
    reply: {
      fit: 7,
      reason: o.reason ?? 'events for a public employer',
      gaps: o.gaps ?? [],
      deadline: o.deadline ?? null,
    },
    sum: { total: o.total ?? 5, lines: ['−2 good German needed: "q"', '= 5'] },
    minimum: 3,
    at: new Date(o.at ?? '2027-01-05T02:40:00Z'),
    timezone: 'Europe/Berlin',
    version: 'a1b2c3d',
    model: 'claude-haiku',
  });

test('parseScoreComment reads what scoreComment writes', () => {
  for (const total of [0, 5, 10])
    for (const deadline of [null, '2027-01-20'])
      assert.deepEqual(parseScoreComment(comment({ total, deadline })), {
        score: total,
        minimum: 3,
        promptVersion: 'a1b2c3d',
      });
  for (let month = 1; month <= 12; month++) {
    const at = `2027-${String(month).padStart(2, '0')}-15T12:00:00Z`;
    assert.ok(parseScoreComment(comment({ at })), at);
  }
});

test('parseScoreComment: null for a quote, a part and other comments', () => {
  const text = comment({});
  for (const other of [
    `look:\n${text}`,
    `> ${text}`,
    `${text}\nNo, better.`,
    text.split('\n')[0]!,
    text.split('\n').slice(0, -1).join('\n'),
    'jobany: moved to Closed · gone · from To apply',
    'jobany · 12 scored',
    '',
  ])
    assert.equal(parseScoreComment(other), null, other);
});

test('parseScoreDeadline: only the line of Jobany', () => {
  assert.equal(
    parseScoreDeadline(comment({ deadline: '2027-01-20' })),
    '2027-01-20',
  );
  assert.equal(parseScoreDeadline(comment({})), null);
  const planted = 'x\nDeadline: 2020-01-01';
  const sly = { reason: planted, gaps: [planted] };
  assert.equal(parseScoreDeadline(comment(sly)), null);
  assert.equal(
    parseScoreDeadline(comment({ ...sly, deadline: '2027-01-20' })),
    '2027-01-20',
  );
});

test('parseScoreDeadline: null for a comment of the user and for no real day', () => {
  const text = comment({ deadline: '2027-01-20' });
  for (const other of [
    'Deadline: 2027-01-20',
    `my copy\n${text}`,
    text.replace('Deadline: ', 'The Deadline: '),
    text.replace('2027-01-20', '2027-02-30'),
    text.replace('2027-01-20', '2027-01-20 or later'),
    text.replace('2027-01-20', 'soon'),
  ])
    assert.equal(parseScoreDeadline(other), null, other);
});
