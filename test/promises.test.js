// The rules the tool never breaks (docs/spec.md).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { audit } from '../src/audit.js';
import { toText } from '../src/report.js';
import { bait, commitAll, fingerprint, git, world } from './helpers.js';

const LOG = '.claude/projects/any/session/subagents/a.jsonl';
const CLI = join(import.meta.dirname, '../src/cli.js');

test('no part of any secret reaches the text, the JSON or an error', (t) => {
  const secrets = [];
  const s = (kind = 'plain') => {
    const value = bait[kind](`bait ${secrets.length}`);
    secrets.push(value);
    return value;
  };
  const dirs = world(t, {
    project: {
      '.env': `API_KEY=${s()}\nDATABASE_URL=postgres://app:${s()}@db.example.org/app\n${s('github')}=1\n`,
      'src/pay.js': `const key = '${s('stripe')}';\n`,
      '.mcp.json': { mcpServers: { a: { command: 'npx', args: ['-y', 'thing', `--token=${s()}`], env: { API_TOKEN: s(), [s()]: s('github') } }, [s()]: { command: 'npx', args: ['thing'] }, b: { url: `https://x.example.org/?api_key=${s()}`, headers: { Authorization: `Bearer ${s()}` } } } },
      '.claude/settings.json': { permissions: { allow: [`Bash(API_TOKEN=${s()} ./run.sh)`, `Bash(curl -H "X: ${s('github')}" *)`] }, enabledPlugins: { [s('github')]: true, [s()]: true }, env: { SERVICE_TOKEN: s(), [s()]: s() } },
      [`.claude/skills/${s('github')}/run.sh`]: 'ls\n',
      'dump.txt': `${'row of data\n'.repeat(400_000)}${s('github')}\n`,
      '.claude/settings.local.json': `{ "env": { "API_TOKEN": "${s()}" }, broken ${s()}`,
      [`notes/${s('github')}.env`]: `API_KEY=${s()}\n`,
      'package.json': `{ "scripts": ${s()}`,
      'package-lock.json': `{ ${s()}`,
      '.github/workflows/deploy.yml': `name: ${s()}\non:\n  push:\n    branches: ['${s()}']\njobs:\n  deploy:\n    name: ${s()}\n    env:\n      KEY: ${s()}\n    steps:\n      - uses: x/${s('github')}@v1\n      - run: deploy --token ${s()} && scp a b:c\n`,
      '.github/workflows/broken.yml': `jobs: &${s()}\n  a: ${s()}\n`,
      'night.sh': `API_TOKEN=${s()} claude -p "${s()}"\n`,
      'web/package.json': { scripts: { [`deploy-${s('github')}`]: `ssh ${s()}@host` }, dependencies: { a: '1' } },
    },
    home: {
      '.zshrc': `export SERVICE_TOKEN=${s()}\nexport OTHER="${s('stripe')}"\n`,
      '.zsh_history': `: 1:0;SERVICE_SECRET=${s()} node x\n: 1:0;curl -H 'token: ${s('github')}'\n`,
      '.npmrc': `//registry.npmjs.org/:_authToken=${s()}\n`,
      '.git-credentials': `https://me:${s()}@github.com\n`,
      '.config/rclone/rclone.conf': `[${s()}]\ntoken = {"a":"${s()}"}\n[copies]\npass = ${s()}\n`,
      '.netrc': `machine x login y password ${s()}\n`,
      '.config/gh/hosts.yml': `github.com:\n  oauth_token: ${s()}\n`,
      '.docker/config.json': { auths: { x: { auth: s() } } },
      '.kube/config': `token: ${s()}\n`,
      '.claude/settings.json': `{ "permissions": ${s()}`,
      '.claude.json': `{ "mcpServers": ${s()}`,
      '.claude/history.jsonl': `{"display":"MY_API_KEY=${s()}","timestamp":1790000000000,"project":"/x/${s('github')}"}\n{"display":"MY_API_KEY=${s()}","timestamp":1790000000000,"project":"/x/${s()}"}\n`,
      'Library/LaunchAgents/a.plist': `<string>cd {PROJECT} && claude -p ${s()} --dangerously-skip-permissions</string>`,
      [LOG]: `{"text":"SERVICE_TOKEN=${s()} and ${s('stripe')}"}\n{"permissionMode":"bypassPermissions","x":"${s()}"}\n{"type":"tool_use","id":"${s()}","name":"WebFetch","input":{"url":"https://${s()}.example.org/${s()}"}}\n`,
      '.ssh/config': `Host x\n  LocalForward 5432 localhost:5432\n  # ${s()}\n`,
    },
  });
  commitAll(dirs.root);
  git(dirs.root, 'config', 'remote.origin.url', `https://${s('github')}@github.com/a/b.git`);
  git(dirs.root, 'config', 'http.extraheader', `AUTHORIZATION: basic ${s()}`);
  writeFileSync(join(dirs.root, '.env'), `API_KEY=${s()}\n`);
  git(dirs.root, 'commit', '-q', '-am', 'two');
  git(dirs.root, 'worktree', 'add', '-q', join(dirs.home, 'second'));
  const shared = `API_KEY=${s()}\nDATABASE_URL=postgres://app:${s()}@db.example.org/app\n${s('github')}_DATABASE_URL=${s()}\n`;
  for (const dir of [dirs.root, join(dirs.home, 'second')]) writeFileSync(join(dir, '.env'), shared);

  renameSync(join(dirs.home, '.claude/projects/any'), join(dirs.home, '.claude/projects', realpathSync(dirs.root).replace(/[^a-zA-Z0-9]/g, '-')));

  const result = audit({ ...dirs, machine: true });
  const env = { ...process.env, HOME: dirs.home };
  const cli = [[], ['--json'], ['--brief']].map((extra) => spawnSync(process.execPath, [CLI, dirs.root, '--machine', ...extra], { env, encoding: 'utf8' }));
  const ask = (id, name, input) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: input } });
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others'], { cwd: dirs.root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const eyes = spawnSync(process.execPath, [join(import.meta.dirname, '../src/server.js')], { env: { ...env, CLAUDE_PROJECT_DIR: dirs.root }, encoding: 'utf8', input: [ask(0, 'list', {}), ask(1, 'search', { words: ['a', 'e', '=', ':', '_', 'key', 'token', 'claude', 'uses', 'deploy'] }), ...files.map((file, i) => ask(i + 2, 'read', { file }))].join('\n') });
  assert.ok(eyes.stdout.includes('night.sh') && eyes.stdout.includes('hidden'), 'the reader showed nothing');
  const output = [eyes.stdout, eyes.stderr, toText(result, Infinity), JSON.stringify(result), ...cli.flatMap((run) => [run.stdout, run.stderr])].join('\n');

  const found = (id) => ['found', 'detail'].flatMap((part) => result.results.find((r) => r.id === id)[part]).join('\n');
  for (const [id, place] of [['PIPE-01', 'deploy.yml'], ['PIPE-04', 'is not fixed'], ['FLEET-01', 'night.sh'], ['ISO-03', 'DATABASE_URL is the same'], ['SEC-01', 'dump.txt'], ['SEC-01', '.git/config  url'], ['SEC-01', '.git/config  extraheader'], ['SEC-02', '.env'], ['SEC-05', 'env SERVICE_TOKEN'], ['SEC-13', 'the session logs'], ['SEC-13', '.zsh_history'], ['SEC-14', '.mcp.json'], ['SEC-17', 'text from outside'], ['SEC-18', 'without questions'], ['SEC-18', 'a.plist'], ['SEC-16', 'skills']]) {
    assert.ok(found(id).includes(place), `${id} did not see the bait in ${place}`);
  }
  for (const secret of secrets) {
    for (let i = 0; i + 8 <= secret.length; i += 1) assert.ok(!output.includes(secret.slice(i, i + 8)), `a part of bait ${secrets.indexOf(secret)} is in the output`);
  }
});

test('a scan leaves the project and the home folder as they were, and remembers nothing', (t) => {
  const dirs = world(t, { project: { '.env': 'A=1\n', 'package.json': {} }, home: { '.zshrc': 'x=1\n' } });
  commitAll(dirs.root);
  const before = [fingerprint(dirs.root), fingerprint(dirs.home)];
  const first = audit({ ...dirs, machine: true });
  assert.deepEqual([fingerprint(dirs.root), fingerprint(dirs.home)], before);
  const told = audit({ ...dirs, machine: true, answers: [{ id: 'DEL-01', option: 'from-git', evidence: first.results.find((r) => r.id === 'DEL-01').evidence }] });
  assert.equal(told.results.find((r) => r.id === 'DEL-01').status, 'pass');
  assert.deepEqual([fingerprint(dirs.root), fingerprint(dirs.home)], before, 'an answer is kept nowhere');
  assert.deepEqual(audit({ ...dirs, machine: true }), first, 'the next run starts from nothing');
});

test('a hostile project runs nothing and leads nowhere', (t) => {
  const dirs = world(t, { project: { 'a.txt': 'x' }, home: { 'outside.env': `API_KEY=${bait.plain('outside')}\n` } });
  commitAll(dirs.root);
  const trap = join(dirs.home, 'trap.sh');
  const sprung = join(dirs.home, 'sprung');
  writeFileSync(trap, `#!/bin/sh\ntouch '${sprung}'\n`);
  chmodSync(trap, 0o755);
  for (const [key, value] of [['core.fsmonitor', trap], ['core.pager', trap], ['pager.log', trap], ['gpg.program', trap], ['log.showSignature', 'true'], ['diff.external', trap], ['core.sshCommand', trap]]) git(dirs.root, 'config', key, value);
  symlinkSync(join(dirs.home, 'outside.env'), join(dirs.root, '.env'));
  symlinkSync(dirs.home, join(dirs.root, 'folder'));
  mkdirSync(join(dirs.root, 'sub'));
  writeFileSync(join(dirs.root, 'sub', '\u001b[2J\u202etxt.env'), `API_KEY=${bait.plain('inside')}\n`);

  const result = audit({ ...dirs, machine: true });
  const text = toText(result);
  assert.ok(!existsSync(sprung), 'a program named by the project was started');
  assert.equal(result.results.find((r) => r.id === 'SEC-02').status, 'pass');
  assert.deepEqual(result.results.find((r) => r.id === 'SEC-01').found.length, 1, 'only the file inside the project');
  assert.ok(!/[\u001b\u202e]/.test(text + JSON.stringify(result)));
  assert.ok(text.includes('u{202e}'));
});

test('exit codes: 0 for any finding, 1 below the minimum, 2 when the audit could not run', (t) => {
  const dirs = world(t, { project: { '.env': `API_KEY=${bait.plain('x')}\n` } });
  const code = (...args) => spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, HOME: dirs.home } }).status;
  assert.equal(code(dirs.root), 0);
  assert.equal(code(dirs.root, '--min', 'security=1'), 1);
  assert.equal(code(dirs.root, '--min', 'security=0'), 0);
  assert.equal(code(join(dirs.root, 'nowhere')), 2);
  assert.equal(code(dirs.root, '--min', 'nothing=1'), 2);
  assert.equal(code(dirs.root, '--unknown'), 2);
});

test('GitHub access comes from gh without asking it for the token', (t) => {
  const dirs = world(t, { home: { 'bin/gh': '#!/bin/sh\n[ "$*" = "auth status" ] || exit 9\necho "  ✓ Logged in to github.com account someone (keyring)"\necho "  - Token scopes: \'gist\', \'repo\', \'workflow\'"\n' } });
  chmodSync(join(dirs.home, 'bin/gh'), 0o755);
  const out = execFileSync(process.execPath, [CLI, dirs.root, '--machine', '--github', '--json'], { env: { ...process.env, HOME: dirs.home, PATH: `${dirs.home}/bin:${process.env.PATH}` }, encoding: 'utf8' });
  const found = JSON.parse(out).results.find((r) => r.id === 'SEC-04');
  assert.deepEqual([found.status, found.found], ['not checked', ['gh, account someone  repo, workflow; whether it can write to this repository is not known']]);
});
