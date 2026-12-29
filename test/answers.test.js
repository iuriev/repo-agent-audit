import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { audit } from '../src/audit.js';
import { QUESTIONS } from '../src/questions.js';
import { toBrief, toText } from '../src/report.js';
import { bait, check, fingerprint, world } from './helpers.js';

const CLI = join(import.meta.dirname, '../src/cli.js');
const at = (id, dirs, options = {}) => check(id, dirs, { machine: true, ...options });
const say = (id, option, dirs) => [{ id, option, evidence: at(id, dirs).evidence }];
const cli = (dirs, ...args) => spawnSync(process.execPath, [CLI, dirs.root, ...args], { env: { ...process.env, HOME: dirs.home }, encoding: 'utf8' });

test('each kind of answer gives its verdict and is marked as the owner’s word', (t) => {
  const dirs = world(t);
  for (const [option, status] of [['from-git', 'pass'], ['by-hand', 'fail'], ['nothing', 'not applicable']]) {
    const result = at('DEL-01', dirs, { answers: say('DEL-01', option, dirs) });
    assert.deepEqual([result.status, result.owner], [status, { answer: option, text: QUESTIONS['DEL-01'].options.find((o) => o.id === option).text }]);
  }
});

test('an answer counts for the scan it is given to, and the next one starts from nothing', (t) => {
  const dirs = world(t);
  const answers = say('DEL-01', 'from-git', dirs);
  assert.equal(at('DEL-01', dirs, { answers }).status, 'pass');
  const next = at('DEL-01', dirs);
  assert.deepEqual([next.status, next.owner, next.misfit], ['not checked', undefined, false]);
  assert.equal(existsSync(join(dirs.home, '.config')), false);
});

test('an answer about another finding is not used, and the report says so', (t) => {
  const settings = (names) => JSON.stringify({ enabledPlugins: Object.fromEntries(names.map((name) => [name, true])) });
  const dirs = world(t, { home: { '.claude/settings.json': settings(['a@x']) } });
  const answers = say('SEC-16', 'harmless', dirs);
  assert.equal(at('SEC-16', dirs, { answers }).status, 'pass');
  writeFileSync(join(dirs.home, '.claude/settings.json'), settings(['a@x', 'b@x']));
  assert.deepEqual([at('SEC-16', dirs, { answers }).status, at('SEC-16', dirs, { answers }).misfit], ['not checked', true]);
  assert.match(toText(audit({ ...dirs, machine: true, answers })), /The answer given was about something else/);
});

test('no answer turns a failure into a pass, and a failure cannot be marked as left', (t) => {
  const dirs = world(t, { project: { '.env': `API_KEY=${bait.plain('one')}\n` } });
  const result = audit({ ...dirs, machine: true, answers: [{ id: 'SEC-01', option: 'pass', evidence: '00000000' }] });
  const sec = result.results.find((r) => r.id === 'SEC-01');
  assert.deepEqual([sec.status, sec.owner, result.levels.security.possible], ['fail', undefined, 0]);
  assert.doesNotMatch(`${toText(result)}${toBrief(result)}`, /on purpose|leftOnPurpose/);
  assert.equal(cli(dirs, '--leave', 'SEC-01@00000000').status, 2);
});

test('a part that could not be read is not a question', (t) => {
  const dirs = world(t);
  for (const id of ['SEC-03', 'SEC-04', 'SEC-13']) assert.equal(check(id, dirs, {}).question, undefined, id);
});

test('the levels count answers and say how many', (t) => {
  const dirs = world(t, { project: { 'vercel.json': '{}' } });
  const { levels } = audit({ ...dirs, machine: true, answers: say('DEL-01', 'from-git', dirs) });
  // The rollback of a hosting service cannot be seen to have been tried: it holds no level, and the level says so.
  assert.deepEqual(levels.delivery, { proven: 2, possible: 2, saidByOwner: 1, readInCode: 0, yoursToCheck: 1, applied: 2 });
  assert.equal(audit({ ...dirs, machine: true }).levels.delivery.proven, 0);
});

test('the command takes what the report offers with the scan, writes nothing and remembers nothing', (t) => {
  const dirs = world(t, { project: { a: '1' } });
  const before = [fingerprint(dirs.root), fingerprint(dirs.home)];
  const { evidence } = JSON.parse(cli(dirs, '--json').stdout).results.find((r) => r.id === 'DEL-01');
  const secret = bait.github('typed');
  for (const bad of [`DEL-01=${secret}@${evidence}`, `DEL-01=yes@${evidence}`, `SEC-01=pass@${evidence}`, 'DEL-01=from-git', `constructor=tried@${evidence}`, `DEL-01=from-git@${evidence}\n`]) {
    const run = cli(dirs, '--answer', bad);
    assert.equal(run.status, 2, bad);
    assert.ok(!`${run.stdout}${run.stderr}`.includes(secret.slice(0, 12)));
  }
  for (const gone of [['--forget', 'DEL-01'], ['--no-answers'], ['--tried', 'x=dead']]) assert.equal(cli(dirs, ...gone).status, 2, gone[0]);
  assert.match(cli(dirs, '--answer', `DEL-01=from-git@${evidence}`).stdout, /DEL-01: said by the owner: A service or CI builds it from git by itself/);
  assert.doesNotMatch(cli(dirs).stdout, /said by the owner/);
  assert.deepEqual([fingerprint(dirs.root), fingerprint(dirs.home)], before);
});

test('every question can be asked: a pass, a failure, and room for "I do not know"', () => {
  for (const [id, { text, step, options }] of Object.entries(QUESTIONS)) {
    assert.ok(text ? text.endsWith('?') : step, id);
    assert.ok(options.some((o) => o.means === 'pass') && options.some((o) => o.means === 'fail'), id);
    assert.equal(new Set(options.map((o) => o.id)).size, options.length, id);
    assert.ok(options.length <= 3, `${id} leaves no room in a question with four options`);
  }
});

test('the specification says which checks may rest on the word of the owner', () => {
  const rows = readFileSync(join(import.meta.dirname, '../docs/spec.md'), 'utf8').split('\n').filter((line) => /^\| [A-Z]+-\d\d \|/.test(line));
  const marked = rows.filter((line) => line.split('|').at(-3).includes('Q')).map((line) => line.split('|')[1].trim());
  assert.deepEqual(marked.sort(), Object.keys(QUESTIONS).sort());
});

test('the short form keeps every open check and its question, and is short', (t) => {
  const dirs = world(t, { project: { 'vercel.json': '{}' } });
  const run = cli(dirs, '--machine', '--brief');
  const brief = JSON.parse(run.stdout);
  const full = JSON.parse(cli(dirs, '--machine', '--json').stdout).results;
  assert.deepEqual(brief.open.map((r) => r.id), full.filter((r) => ['fail', 'not checked'].includes(r.status)).map((r) => r.id));
  assert.deepEqual(brief.yours.map((r) => [r.id, Boolean(r.step)]), full.filter((r) => r.status === 'yours to check').map((r) => [r.id, true]));
  // What agents can read in the code is never a question to the owner.
  assert.ok(brief.open.every((r) => Boolean(r.question?.text) === Boolean(full.find((f) => f.id === r.id).question?.text && !full.find((f) => f.id === r.id).toRead)));
  assert.ok(brief.toRead.length > 0 && brief.toRead.every((r) => !brief.open.find((o) => o.id === r.id).question?.text));
  assert.equal(brief.open.length + brief.yours.length + brief.settled.length, full.length);
  assert.ok(brief.open.filter((r) => r.status === 'fail').every((r) => Number.isInteger(r.levelIfMendedAlone) && r.levelIfMendedAlone <= brief.afterMending[r.direction]), 'what mending brings is counted');
  assert.ok(brief.settled.filter((r) => r.status === 'pass').every((r) => r.title && r.direction), 'what passed is named, so that a level is no empty claim');
  assert.ok(run.stdout.length < 25_000, String(run.stdout.length));
});

test('every check that asks has a question', () => {
  const root = join(import.meta.dirname, '../src/checks');
  const asked = new Set();
  for (const file of ['security.js', 'isolation.js', 'pipeline.js']) {
    let id;
    for (const line of readFileSync(join(root, file), 'utf8').split('\n')) {
      id = /^\s+id: '([A-Z]+-\d+)'/.exec(line)?.[1] ?? id;
      if (/\bquestion\(|run: ask\(/.test(line) && id) asked.add(id);
    }
  }
  assert.deepEqual([...asked].sort(), Object.keys(QUESTIONS).sort());
});

test('the report marks each level by colour and ends with what raises it', (t) => {
  const result = audit({ ...world(t, { project: { 'vercel.json': '{}' } }), machine: true });
  const text = toText(result);
  assert.match(text, /🔴 security {3}proven 0/);
  assert.match(text, /TO RAISE EACH LEVEL\n\n {2}🔴 security: 0 of 2, to reach 1:\n {6}SEC-\d\d {2}(?:mend|settle): /);
  const { improve, levels } = JSON.parse(toBrief(result));
  for (const [direction, held] of Object.entries(improve)) {
    assert.equal(held.length === 0, levels[direction].proven === 2, direction);
    for (const one of held) assert.equal(result.results.find((r) => r.id === one.id).level, levels[direction].proven + 1);
  }
});
