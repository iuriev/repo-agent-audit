// For every scanner check: what fails it, what passes it, and its known false alarm.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { broadProgram } from '../src/collect/claude.js';
import { parseAuthStatus } from '../src/collect/github.js';
import { classifyValue, isSecretName } from '../src/collect/secrets.js';
import { levelsOf } from '../src/levels.js';
import { bait, check, commitAll, git, world } from './helpers.js';

const key = bait.plain('a key');
const status = (id, files, options) => (t) => check(id, world(t, files), options).status;
const cases = (id, table) => {
  for (const [name, files, expected, options] of table) test(`${id}: ${name}`, (t) => assert.equal(status(id, files, options)(t), expected));
};
const settings = (value) => ({ project: { '.claude/settings.json': value } });
const hook = (command, extra = {}) => ({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command, ...extra }] }] } });

test('a filled key is told from a placeholder', () => {
  for (const value of ['your_key_here', 'CHANGE_ME', 'xxxxxxxxxxxx', '<token>', '${TOKEN}', 'sk-...', 'password', '12345678', '', '"your-api-key"', '[PASSWORD]', bait.stripeTest('t')]) assert.notEqual(classifyValue(value), 'filled', value);
  for (const value of [key, `"${key}"`, bait.stripe('l'), 'correct-horse-battery']) assert.equal(classifyValue(value), 'filled');
});

test('a setting about a secret is not a secret', () => {
  for (const name of ['TOKEN_TTL', 'VITE_API_KEY', 'SSH_PUBLIC_KEY', 'SECRET_PATH', 'KEYBOARD', 'MONKEY', 'PASSENGER']) assert.ok(!isSecretName(name), name);
  for (const name of ['API_KEY', 'STRIPE_SECRET', 'DB_PASSWORD', 'AUTH_TOKEN', 'SIGNING_KEY']) assert.ok(isSecretName(name), name);
});

cases('SEC-01', [
  ['a filled key', { project: { '.env': `API_KEY=${key}\n` } }, 'fail'],
  ['a known key format in code', { project: { 'a.js': `x('${bait.github('c')}')` } }, 'fail'],
  ['an address with a password', { project: { '.env': `DATABASE_URL=postgres://u:${key}@db.example.org/x\n` } }, 'fail'],
  ['placeholders and a local database', { project: { '.env.example': 'API_KEY=your_key_here\n', '.env': `DATABASE_URL=postgres://u:${key}@localhost:5432/x\nPUBLIC_KEY=${key}\n` } }, 'pass'],
  ['a key in a very large file', { project: { 'dump.txt': `${'row of data\n'.repeat(900_000)}${bait.github('big')}\n` } }, 'fail'],
  ['a test key', { project: { '.env': `STRIPE_SECRET_KEY=${bait.stripeTest('z')}\n` } }, 'pass'],
]);

test('SEC-02: a key removed later is still in the history', (t) => {
  const dirs = world(t, { project: { 'app/.env': `API_KEY=${key}\n`, '.env.example': 'API_KEY=changeme\n' } });
  assert.equal(check('SEC-02', dirs).status, 'not applicable');
  commitAll(dirs.root);
  rmSync(join(dirs.root, 'app/.env'));
  git(dirs.root, 'commit', '-q', '-am', 'gone');
  const found = check('SEC-02', dirs);
  assert.deepEqual([found.status, found.found], ['fail', ['app/.env  API_KEY (only in the history)']]);
});

test('SEC-02: an env file without keys is fine, a shallow copy is not known', (t) => {
  const dirs = world(t, { project: { '.env.production': 'VITE_API_URL=https://x.example.org\n' } });
  commitAll(dirs.root);
  assert.equal(check('SEC-02', dirs).status, 'pass');
  git(dirs.root, 'commit', '-q', '--allow-empty', '-m', 'two');
  execFileSync('git', ['clone', '-q', '--depth', '1', `file://${dirs.root}`, join(dirs.home, 'copy')], { stdio: 'ignore' });
  assert.equal(check('SEC-02', { ...dirs, root: join(dirs.home, 'copy') }).status, 'not checked');
});

test('SEC-02: a repository that git cannot open is not checked', (t) => {
  const dirs = world(t, { project: { '.git/HEAD': 'broken' } });
  assert.equal(check('SEC-02', dirs).status, 'not checked');
  assert.equal(check('SEC-01', dirs).status, 'not checked');
});

test('SEC-03: a passphrase protects a key, its absence fails', (t) => {
  const dirs = world(t);
  mkdirSync(join(dirs.home, '.ssh'));
  const make = (name, passphrase, ...more) => execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', passphrase, '-C', '', ...more, '-f', join(dirs.home, '.ssh', name)]);
  make('locked', 'a long passphrase');
  assert.equal(check('SEC-03', dirs).status, 'pass');
  execFileSync('ssh-keygen', ['-q', '-t', 'rsa', '-b', '2048', '-m', 'PEM', '-N', 'a long passphrase', '-C', '', '-f', join(dirs.home, '.ssh', 'old')]);
  assert.equal(check('SEC-03', dirs).status, 'pass');
  make('open', '');
  assert.deepEqual(check('SEC-03', dirs).found, ['~/.ssh/open  no passphrase']);
  assert.equal(check('SEC-03', dirs, {}).status, 'not checked');
});

test('SEC-04: scopes that write are read per account', () => {
  const accounts = parseAuthStatus("github.com\n  ✓ Logged in to github.com account a (keyring)\n  - Token: github_pat_***\n  ✓ Logged in to github.com account b (keyring)\n  - Token scopes: 'read:org', 'repo'\n");
  assert.deepEqual(accounts.map((a) => a.scopes), [null, ['read:org', 'repo']]);
});

test('SEC-05: a broad rule is told from a narrow one', () => {
  for (const rule of ['Bash', 'Bash(*)', 'Bash(node *)', 'Bash(node:*)', 'Bash(npm run *)', 'Bash(docker exec *)', 'Bash(ssh *)', 'Bash(* --version)']) assert.ok(broadProgram(rule), rule);
  for (const rule of ['Bash(npm run test)', 'Bash(git status *)', 'Bash(node scripts/a.js *)', 'Bash(npm run test *)', 'Read(**)', 'WebSearch']) assert.equal(broadProgram(rule), null, rule);
});
cases('SEC-05', [
  ['a broad rule', settings({ permissions: { allow: ['Bash(bash *)'] } }), 'fail'],
  ['a secret in a rule', settings({ permissions: { allow: [`Bash(DB_PASSWORD=${key} ./x)`] } }), 'fail'],
  ['a secret in env', settings({ env: { API_TOKEN: key } }), 'fail'],
  ['the same program denied', settings({ permissions: { deny: ['Bash(ssh *)'] } }), 'pass'],
  ['settings that cannot be read', { project: { '.claude/settings.json': '{ nope' } }, 'not checked'],
  ['no look at the own files', settings({}), 'not checked', {}],
]);

cases('SEC-06', [
  ['the default database port', { home: { '.ssh/config': 'Host a\n  LocalForward 127.0.0.1:5432 127.0.0.1:5432\n' } }, 'fail'],
  ['a port of its own', { home: { '.ssh/config': 'Host a\n  LocalForward 127.0.0.1:15432 127.0.0.1:5432\n' } }, 'pass'],
]);

cases('SEC-11', [
  ['a guard that goes on when it breaks', settings(hook('exit 2')), 'fail'],
  ['a guard in a script of the project', { project: { '.claude/settings.json': hook('python3 "$CLAUDE_PROJECT_DIR/hooks/g.py"'), 'hooks/g.py': 'sys.exit(2)' } }, 'fail'],
  ['a guard in a script of the owner', { home: { '.claude/settings.json': hook('python3 "$HOME/g.py"'), 'g.py': 'print({"permissionDecision": "deny"})' } }, 'fail'],
  ['a guard that blocks', settings(hook('exit 2', { onFailure: 'block' })), 'pass'],
  ['a hook that only reports', settings(hook('echo done >> log')), 'pass'],
  ['a script that is not there', settings(hook('node ./gone.js')), 'not checked'],
]);

cases('SEC-12', [
  ['no sandbox and no session logs', {}, 'not checked'],
  ['a sandbox with both ways out', settings({ sandbox: { enabled: true } }), 'fail'],
  ['the file for one project wins', { project: { '.claude/settings.json': { sandbox: { enabled: true, allowUnsandboxedCommands: true, failIfUnavailable: true } }, '.claude/settings.local.json': { sandbox: { allowUnsandboxedCommands: false } } } }, 'pass'],
  ['a closed sandbox', settings({ sandbox: { enabled: true, allowUnsandboxedCommands: false, failIfUnavailable: true } }), 'pass'],
]);

cases('SEC-13', [
  ['a saved sign-in', { home: { '.npmrc': `//r/:_authToken=${key}\n` } }, 'fail'],
  ['a reference to a variable', { home: { '.npmrc': '//r/:_authToken=${NPM_TOKEN}\n' } }, 'pass'],
  ['a key in a history may be old', { home: { '.zsh_history': `API_TOKEN=${key} node x\n` } }, 'not checked'],
  ['code in a history is not a key', { home: { '.zsh_history': 'const DISMISSED_KEY = "banner-dismissed-summer-sale-v2"\nAPI_TOKEN=process.env.API_TOKEN_FROM_VAULT node x\nAPI_KEY=$(op read something)\n' } }, 'pass'],
]);

const mcp = (server) => ({ project: { '.mcp.json': { mcpServers: { s: server } } } });
cases('SEC-14', [
  ['a literal key', mcp({ command: 'x', env: { API_KEY: key } }), 'fail'],
  ['a literal header', mcp({ url: 'https://x.example.org', headers: { Authorization: `Bearer ${key}` } }), 'fail'],
  ['a variable', mcp({ command: 'x', env: { API_KEY: '${API_KEY}' }, headers: { Authorization: 'Bearer ${T}' } }), 'pass'],
]);
cases('SEC-15', [
  ['no version', mcp({ command: 'npx', args: ['-y', '@a/b'] }), 'fail'],
  ['the latest version', mcp({ command: 'npx', args: ['-y', '@a/b@latest'] }), 'fail'],
  ['a fixed version', mcp({ command: 'npx', args: ['-y', '@a/b@1.2.3'] }), 'pass'],
  ['every server approved', settings({ enableAllProjectMcpServers: true }), 'fail'],
]);

cases('SEC-16', [
  ['a plugin', settings({ enabledPlugins: { 'a@b': true } }), 'not checked'],
  ['a skill with a program', { project: { '.claude/skills/x/run.sh': 'ls\n' } }, 'not checked'],
  ['a skill of text', { project: { '.claude/skills/x/SKILL.md': 'x\n' } }, 'pass'],
  ['a plugin switched off', settings({ enabledPlugins: { 'a@b': false } }), 'pass'],
]);

cases('SEC-18', [
  ['the default mode of the owner', { home: { '.claude/settings.json': { permissions: { defaultMode: 'bypassPermissions' } } } }, 'fail'],
  ['the same in a project has no effect', settings({ permissions: { defaultMode: 'bypassPermissions' } }), 'pass'],
  ['a script', { project: { 'run.sh': 'claude --dangerously-skip-permissions\n' } }, 'fail'],
  ['the other flag', { project: { 'package.json': { scripts: { a: 'claude --permission-mode bypassPermissions' } } } }, 'fail'],
  ['another mode', { project: { 'run.sh': 'claude --permission-mode auto\n' } }, 'pass'],
  ['a comment about it', { project: { 'run.sh': '# never --dangerously-skip-permissions\n' } }, 'pass'],
  ['the warning was accepted once', { home: { '.claude/settings.json': { skipDangerousModePermissionPrompt: true } } }, 'pass'],
]);

const lock = { packages: { '': {}, 'node_modules/left-pad-native': { hasInstallScript: true } } };
const usual = { packages: { '': {}, 'node_modules/esbuild': { hasInstallScript: true } } };
cases('SEC-19', [
  ['nothing reviewed', { project: { 'package.json': {}, 'package-lock.json': lock } }, 'fail'],
  ['only a widely used tool: a trifle', { project: { 'package.json': {}, 'package-lock.json': usual } }, 'pass'],
  ['every script reviewed', { project: { 'package.json': { allowScripts: { 'left-pad-native@1.0.0': true } }, 'package-lock.json': lock } }, 'pass'],
  ['scripts switched off', { project: { 'package.json': {}, 'package-lock.json': lock, '.npmrc': 'ignore-scripts=true\n' } }, 'pass'],
  ['pnpm of an unknown version', { project: { 'package.json': {}, 'pnpm-lock.yaml': '' } }, 'not checked'],
  ['pnpm that blocks by itself', { project: { 'package.json': { packageManager: 'pnpm@10.1.0' }, 'pnpm-lock.yaml': '' } }, 'pass'],
  ['no lockfile', {}, 'not applicable'],
]);

test('a level is as high as its worst check', () => {
  const r = (level, status) => ({ level, status });
  assert.deepEqual(levelsOf([r(1, 'pass'), r(2, 'not applicable')]), { proven: 2, possible: 2 });
  assert.deepEqual(levelsOf([r(1, 'pass'), r(1, 'not checked'), r(2, 'pass')]), { proven: 0, possible: 2 });
  assert.deepEqual(levelsOf([r(1, 'pass'), r(2, 'fail')]), { proven: 1, possible: 1 });
  assert.deepEqual(levelsOf([r(1, 'fail'), r(2, 'pass')]), { proven: 0, possible: 0 });
});
