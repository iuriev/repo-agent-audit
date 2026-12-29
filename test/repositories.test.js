import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { audit } from '../src/audit.js';
import { Project } from '../src/collect/files.js';
import { Reader } from '../src/collect/reader.js';
import { repositoriesIn } from '../src/collect/repositories.js';
import { toBrief, toText } from '../src/report.js';
import { bait, commitAll, git, world } from './helpers.js';

const CLI = join(import.meta.dirname, '../src/cli.js');
const DEPLOY = (needs) => `on:\n  push:\n    branches: [main]\npermissions:\n  contents: read\njobs:\n  test:\n    runs-on: x\n    steps:\n      - run: npx eslint . && node --test\n  deploy:\n    runs-on: x\n${needs ? '    needs: test\n' : ''}    steps:\n      - run: npx wrangler deploy\n`;
const one = (result, id) => result.results.find((r) => r.id === id);

/** The outer repository ignores the ones inside, as a wrapper does. */
function several(t, inside, outer = {}) {
  const dirs = world(t, { project: { '.gitignore': `${Object.keys(inside).map((name) => `${name}/`).join('\n')}\n`, 'CLAUDE.md': 'x\n', ...outer } });
  commitAll(dirs.root);
  for (const [name, files] of Object.entries(inside)) {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dirs.root, name, file)), { recursive: true });
      writeFileSync(join(dirs.root, name, file), text);
    }
    const ignored = files['.env'];
    git(join(dirs.root, name), 'init', '-q', '-b', 'main');
    git(join(dirs.root, name), 'add', '-A', ...(ignored ? [] : ['-f']));
    git(join(dirs.root, name), 'commit', '-q', '-m', 'one');
  }
  return dirs;
}

test('a repository inside is read, the worst one counts, and each is named', (t) => {
  const dirs = several(t, { good: { '.github/workflows/d.yml': DEPLOY(true) }, bad: { '.github/workflows/d.yml': DEPLOY(false) } });
  const result = audit(dirs);
  const waits = one(result, 'PIPE-01');
  assert.deepEqual([waits.status, waits.repositories.fail, waits.repositories.pass], ['fail', ['bad'], ['good']]);
  assert.match(waits.found[0], /^bad\/\.github\/workflows\/d\.yml:\d+ {2}job deploy: does not wait/);
  assert.equal(result.levels.pipeline.proven, 0);
  assert.deepEqual(result.repositories, { read: ['bad', 'good'], skipped: [], behind: [] });
  assert.match(toText(result), /This folder holds 2 more repositories: bad, good\./);
});

test('a key in the history or an env file of a repository inside is judged by its own git', (t) => {
  const line = `API_KEY=${bait.plain('one')}\n`;
  const kept = audit(several(t, { a: { '.env': line, '.gitignore': '.env\n' } }));
  assert.deepEqual([one(kept, 'SEC-01').status, one(kept, 'SEC-02').status], ['pass', 'pass']);
  const held = audit(several(t, { a: { 'prod.env': line } }));
  assert.deepEqual([one(held, 'SEC-01').status, one(held, 'SEC-02').status, one(held, 'SEC-02').found], ['fail', 'fail', ['a/prod.env  API_KEY']]);
  assert.ok(!toBrief(held).includes(bait.plain('one')));
});

test('the user of a key and the reading agents see the repositories inside', (t) => {
  const dirs = several(t, { a: { 'prod.env': `MAIL_KEY=${bait.plain('one')}\n` }, b: { 'src/mail.js': 'send(process.env.MAIL_KEY);\n' } });
  assert.deepEqual(one(audit(dirs), 'SEC-01').detail, ['MAIL_KEY  used by b/src/mail.js']);
  const reader = new Reader(new Project(dirs.root));
  assert.ok(reader.list().files.includes('b/src/mail.js') && !reader.list().files.includes('a/prod.env'));
});

test('a copy, a second working tree and a foreign program are not judged as the project', (t) => {
  const dirs = several(t, { a: { 'x.js': '1\n' }, copy: { 'x.js': '1\n' }, 'vendor/lib': { 'package.json': '{"scripts":{"stop":"pkill node"}}' } });
  for (const name of ['a', 'copy']) git(join(dirs.root, name), 'remote', 'add', 'origin', 'https://github.com/acme/a.git');
  git(join(dirs.root, 'a'), 'worktree', 'add', '-q', join(dirs.root, 'tree'), '-b', 'two');
  assert.deepEqual(repositoriesIn(new Project(dirs.root)), { names: ['a'], skipped: ['copy', 'vendor/lib'] });
  assert.equal(one(audit(dirs), 'ISO-01').status, 'pass');
});

test('the command reads them in threads with the same result, and a long report stays whole', (t) => {
  const names = Array.from({ length: 14 }, (_, i) => `service-with-a-long-name-${i}`);
  const dirs = several(t, Object.fromEntries(names.map((name) => [name, { '.github/workflows/d.yml': DEPLOY(false), 'docker-compose.yml': 'services:\n  db:\n    image: postgres:17\n    container_name: x\n' }])));
  const run = (...args) => spawnSync(process.execPath, [CLI, dirs.root, ...args], { env: { ...process.env, HOME: dirs.home }, encoding: 'utf8' }).stdout;
  assert.deepEqual(JSON.parse(run('--json')), JSON.parse(JSON.stringify(audit(dirs))));
  const brief = run('--brief');
  assert.ok(brief.length < 25_000, String(brief.length));
  assert.equal(JSON.parse(brief).open.find((r) => r.id === 'PIPE-01').repositories.fail.length, 14, 'every repository is named, also when the examples are cut');
});

test('a direction to which nothing applies is neither good nor bad', (t) => {
  const result = audit(world(t, { project: { 'a.txt': 'x' } }));
  assert.equal(result.levels.pipeline.applied, 0);
  assert.match(toText(result), /⚪ pipeline/);
});
