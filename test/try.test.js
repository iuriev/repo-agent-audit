import assert from 'node:assert/strict';
import { test } from 'node:test';
import { triedCode } from '../src/answers.js';
import { tryKeys } from '../src/try.js';
import { bait, check, world } from './helpers.js';

const telegram = (seed) => ['1234567', '89:A', 'A', bait.plain(seed).slice(0, 33)].join('');
const posthog = (seed) => ['ph', 'x_', bait.plain(seed)].join('');
const line = (display, day) => `${JSON.stringify({ display, timestamp: Date.parse(day), project: '/work/shop' })}\n`;
const history = (...lines) => ({ home: { '.claude/history.jsonl': lines.join('') } });
const answers = (table) => async (url, options) => {
  const known = Object.keys(table).find((key) => `${url} ${options.headers?.Authorization ?? ''}`.includes(key));
  if (table[known] instanceof Error) throw table[known];
  return { status: table[known] ?? 500 };
};

test('a key goes only to its own provider, and only what became of it is kept', async (t) => {
  const [one, two, git] = [telegram('one'), posthog('two'), bait.github('three')];
  const dirs = world(t, history(line(one, '2026-09-01'), line(two, '2026-09-02'), line(git, '2026-09-03')));
  const calls = [];
  const tried = await tryKeys(dirs.root, dirs.home, async (url, options) => {
    calls.push([new URL(url).host, options.method, options.redirect, url.includes(one), (options.headers?.Authorization ?? '').includes(two)]);
    return { status: 401 };
  });
  assert.deepEqual(calls, [['api.telegram.org', 'GET', 'error', true, false], ['us.posthog.com', 'GET', 'error', false, true], ['eu.posthog.com', 'GET', 'error', false, true]]);
  assert.deepEqual(tried.map((x) => [x.name, x.folder, x.day, x.state]), [['a Telegram bot token', 'shop', '2026-09-01', 'dead'], ['a personal PostHog key', 'shop', '2026-09-02', 'dead']]);
  for (const key of [one, two, git]) assert.ok(!JSON.stringify(tried).includes(key.slice(4, 14)));
});

test('dead only when every key is, and trouble on the way is not an answer', async (t) => {
  const [a, b] = [telegram('a'), telegram('b')];
  const dirs = world(t, history(line(a, '2026-09-01'), line(b, '2026-09-01')));
  const state = async (table) => (await tryKeys(dirs.root, dirs.home, answers(table)))[0].state;
  assert.equal(await state({ [a]: 401, [b]: 401 }), 'dead');
  assert.equal(await state({ [a]: 401, [b]: 200 }), 'works');
  assert.equal(await state({ [a]: 401, [b]: 429 }), 'unknown');
  assert.equal(await state({ [a]: 401, [b]: new Error(b) }), 'unknown');
  const other = world(t, history(line(posthog('c'), '2026-09-01')));
  assert.equal((await tryKeys(other.root, other.home, answers({ 'eu.posthog.com': 403, 'us.posthog.com': 401 })))[0].state, 'works');
});

test('SEC-13 follows the trial of the same run, and the next run knows nothing of it', async (t) => {
  const dirs = world(t, history(line(telegram('a'), '2026-09-01')));
  const at = (tried) => check('SEC-13', dirs, { machine: true, ...(tried ? { tried } : {}) });
  assert.deepEqual([at().status, at().canTry.length], ['not checked', 1]);
  for (const [status, expected] of [[401, 'pass'], [200, 'fail'], [500, 'not checked']]) {
    const tried = new Map((await tryKeys(dirs.root, dirs.home, async () => ({ status }))).map((key) => [triedCode(key), key.state]));
    assert.deepEqual([at(tried).status, at(tried).canTry.length], [expected, 0]);
    assert.ok(!JSON.stringify([...tried]).includes('shop'));
  }
  assert.deepEqual([at().status, at().canTry.length], ['not checked', 1]);
  assert.equal(at(new Map([['00000000', 'dead']])).status, 'not checked');
});

test('the name of an AWS key without its secret is no key', (t) => {
  const id = ['AK', 'IA', 'Q7ZK3M9XW2LD8RTB'].join('');
  const secret = ['wJ4lrXUtn', 'FEMI7K7MD', 'NGbPxRfiC', 'YzHq2kL8vT3ab'].join('');
  assert.equal(secret.length, 40);
  assert.equal(check('SEC-13', world(t, history(line(`user ${id}`, '2026-09-01')))).status, 'pass');
  assert.equal(check('SEC-13', world(t, history(line(`${id} ${secret}`, '2026-09-01')))).status, 'not checked');
});

test('SEC-09 names only keys that the deploy gives to production', (t) => {
  const deploy = (name) => ({ '.env': `API_KEY=${bait.plain('one')}\n`, '.github/workflows/deploy.yml': `on: push\njobs:\n  deploy:\n    steps:\n      - run: scp -r dist me@host:/srv\n        env:\n          X: \${{ secrets.${name} }}\n` });
  assert.equal(check('SEC-09', world(t, { project: deploy('OTHER_KEY') })).status, 'pass');
  const shared = check('SEC-09', world(t, { project: deploy('API_KEY') }));
  assert.deepEqual([shared.status, shared.found, shared.question], ['yours to check', ['API_KEY'], undefined]);
});
