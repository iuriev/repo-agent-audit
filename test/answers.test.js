import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { answersFile, saveAnswers } from '../src/answers.js';
import { audit } from '../src/audit.js';
import { QUESTIONS } from '../src/questions.js';
import { toBrief, toText } from '../src/report.js';
import { bait, check, commitAll, fingerprint, git, world } from './helpers.js';

const CLI = join(import.meta.dirname, '../src/cli.js');
const NOW = Date.parse('2026-12-24T12:00:00Z');
const DAY = 86_400_000;
const at = (id, dirs, now = NOW, options = {}) => check(id, dirs, { machine: true, now, ...options });
const say = (id, option, dirs, now = NOW) => saveAnswers(dirs.root, dirs.home, { answers: [{ id, option, evidence: at(id, dirs, now).evidence }] }, now);
const cli = (dirs, ...args) => spawnSync(process.execPath, [CLI, dirs.root, ...args], { env: { ...process.env, HOME: dirs.home }, encoding: 'utf8' });

test('each kind of answer gives its verdict and is marked as the owner’s word', (t) => {
  const dirs = world(t);
  for (const [option, status] of [['done', 'pass'], ['open', 'fail'], ['no-server', 'not applicable']]) {
    say('SEC-08', option, dirs);
    const result = at('SEC-08', dirs);
    assert.deepEqual([result.status, result.owner.answer, result.owner.on], [status, option, '2026-12-24']);
  }
});

test('an answer counts for 90 days and never from the future', (t) => {
  const dirs = world(t);
  say('SEC-08', 'done', dirs);
  assert.equal(at('SEC-08', dirs, NOW + 88 * DAY).status, 'pass');
  const old = at('SEC-08', dirs, NOW + 91 * DAY);
  assert.deepEqual([old.status, old.outdated, old.owner], ['not checked', true, undefined]);
  assert.equal(at('SEC-08', dirs, NOW - 3 * DAY).status, 'not checked');
});

test('an answer does not cover what appeared after it', (t) => {
  const settings = (names) => JSON.stringify({ enabledPlugins: Object.fromEntries(names.map((name) => [name, true])) });
  const dirs = world(t, { home: { '.claude/settings.json': settings(['a@x']) } });
  say('SEC-16', 'harmless', dirs);
  assert.equal(at('SEC-16', dirs).status, 'pass');
  writeFileSync(join(dirs.home, '.claude/settings.json'), settings(['a@x', 'b@x']));
  assert.deepEqual([at('SEC-16', dirs).status, at('SEC-16', dirs).outdated], ['not checked', true]);
});

test('no answer turns a failure into a pass, and one left on purpose still fails', (t) => {
  const dirs = world(t, { project: { '.env': `API_KEY=${bait.plain('one')}\n` } });
  const { evidence } = at('SEC-01', dirs);
  saveAnswers(dirs.root, dirs.home, { answers: [{ id: 'SEC-01', option: 'pass', evidence }], accepted: [{ id: 'SEC-01', evidence }] }, NOW);
  const result = audit({ ...dirs, machine: true, now: NOW });
  const sec = result.results.find((r) => r.id === 'SEC-01');
  assert.deepEqual([sec.status, sec.leftOnPurpose, result.levels.security.possible], ['fail', '2026-12-24', 0]);
  assert.match(toText(result), /left it on purpose on 2026-12-24\. The danger remains/);
  writeFileSync(join(dirs.root, '.env'), `API_KEY=${bait.plain('one')}\nOTHER_KEY=${bait.plain('two')}\n`);
  assert.equal(at('SEC-01', dirs).leftOnPurpose, null);
});

test('a failure that the owner’s own answer gave can be left on purpose too', (t) => {
  const dirs = world(t);
  const { evidence } = at('SEC-08', dirs);
  const leave = (option) => saveAnswers(dirs.root, dirs.home, { answers: [{ id: 'SEC-08', option, evidence }], accepted: [{ id: 'SEC-08', evidence }] }, NOW);
  leave('open');
  const result = audit({ ...dirs, machine: true, now: NOW });
  const sec = result.results.find((r) => r.id === 'SEC-08');
  assert.deepEqual([sec.status, sec.owner.answer, sec.leftOnPurpose], ['fail', 'open', '2026-12-24']);
  assert.equal(JSON.parse(toBrief(result)).open.find((r) => r.id === 'SEC-08').leftOnPurpose, '2026-12-24');
  leave('done');
  assert.deepEqual([at('SEC-08', dirs).status, at('SEC-08', dirs).leftOnPurpose], ['pass', null]);
});

test('a part that could not be read is not a question', (t) => {
  const dirs = world(t);
  for (const id of ['SEC-03', 'SEC-04', 'SEC-13']) assert.equal(check(id, dirs, {}).question, undefined, id);
});

test('the levels count answers and say how many', (t) => {
  const dirs = world(t, { project: { 'vercel.json': '{}' } });
  say('DEL-01', 'from-git', dirs);
  const { levels } = audit({ ...dirs, machine: true, now: NOW });
  assert.deepEqual(levels.delivery, { proven: 1, possible: 2, saidByOwner: 1, readInCode: 0 });
  assert.equal(audit({ ...dirs, machine: true, now: NOW, answers: false }).levels.delivery.proven, 0);
});

test('working trees of one repository share the answers, other projects do not', (t) => {
  const dirs = world(t, { project: { a: '1' } });
  commitAll(dirs.root);
  git(dirs.root, 'worktree', 'add', '-q', join(dirs.home, 'second'));
  assert.equal(answersFile(dirs.root, dirs.home), answersFile(join(dirs.home, 'second'), dirs.home));
  assert.notEqual(answersFile(dirs.root, dirs.home), answersFile(world(t).root, dirs.home));
});

test('the command saves what the report offers, and nothing else', (t) => {
  const dirs = world(t, { project: { a: '1' } });
  const before = fingerprint(dirs.root);
  const { evidence } = JSON.parse(cli(dirs, '--json').stdout).results.find((r) => r.id === 'SEC-08');
  const secret = bait.github('typed');
  for (const bad of [`SEC-08=${secret}@${evidence}`, `SEC-08=yes@${evidence}`, `SEC-01=pass@${evidence}`, 'SEC-08=done', `constructor=tried@${evidence}`, `SEC-08=done@${evidence}\n`]) {
    const run = cli(dirs, '--answer', bad);
    assert.equal(run.status, 2, bad);
    assert.ok(!`${run.stdout}${run.stderr}`.includes(secret.slice(0, 12)));
  }
  assert.equal(existsSync(join(dirs.home, '.config')), false);
  assert.equal(cli(dirs, '--answer', `SEC-08=done@${evidence}`).status, 0);
  assert.match(cli(dirs).stdout, /SEC-08: said by the owner on \d{4}-\d\d-\d\d: Yes, I have got in another way before/);
  const file = answersFile(dirs.root, dirs.home);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(dirname(file)).length, 1);
  assert.equal(fingerprint(dirs.root), before);
  assert.equal(cli(dirs, '--forget', 'SEC-08').status, 0);
  assert.doesNotMatch(cli(dirs).stdout, /said by the owner/);
});

test('answers that cannot be read count for nothing and are not overwritten', (t) => {
  const dirs = world(t);
  const file = answersFile(dirs.root, dirs.home);
  mkdirSync(dirname(file), { recursive: true });
  for (const text of ['{ broken', '{"schemaVersion":9}', 'null', '{"schemaVersion":1,"answers":null,"accepted":{}}']) {
    writeFileSync(file, text);
    const result = audit({ ...dirs, machine: true, now: NOW });
    assert.equal(result.answersBroken, true, text);
    assert.match(toText(result), /could not be read/);
    assert.equal(cli(dirs, '--forget', 'SEC-08').status, 2);
    assert.equal(readFileSync(file, 'utf8'), text);
  }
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
  assert.ok(brief.open.every((r) => Boolean(r.question) === Boolean(full.find((f) => f.id === r.id).question)));
  assert.equal(brief.open.length + brief.settled.length, full.length);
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
