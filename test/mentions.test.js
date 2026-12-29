import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { commitsBehind } from '../src/collect/git.js';
import { bait, check, world } from './helpers.js';

test('a question about the server names it and its hosting', (t) => {
  const home = { '.ssh/config': 'Host shop-prod 10.1.2.3\n  User root\nHost code\n  User git\n' };
  const project = { 'docs/a.md': 'On the droplet: ssh root@shop-prod\nssh git@code\nssh root@elsewhere\n', 'docs/b.md': 'DigitalOcean bill\n' };
  const result = check('SEC-08', world(t, { home, project }));
  assert.deepEqual(result.found, ['server shop-prod, named in docs/a.md']);
  assert.match(result.note, /DigitalOcean.*cloud\.digitalocean\.com/);
  const one = check('SEC-08', world(t, { project: { 'a.md': 'Not on a droplet\n' } }));
  assert.deepEqual([one.found, /DigitalOcean/.test(one.note)], [[], false]);
});

test('a key says what it is for, or that nothing uses it', (t) => {
  const env = `API_KEY=${bait.plain('one')}\nOLD_API_KEY=${bait.plain('two')}\n`;
  const project = { '.env': env, '.claude/worktrees/x/src/mail.js': 'API_KEY', 'src/mail.js': 'send(process.env.API_KEY);\n', 'src/mail.test.js': 'OLD_API_KEY\n', 'README.md': 'Set OLD_API_KEY\n' };
  assert.deepEqual(check('SEC-01', world(t, { project })).detail, ['API_KEY  used by src/mail.js', 'OLD_API_KEY  no program here was seen to use it. A name can be put together in the code, so ask who set it before the line goes']);
});

test('an SSH key without a passphrase says which program uses it', (t) => {
  const home = { '.ssh/robot': '-----BEGIN OPENSSH PRIVATE KEY-----\n' + Buffer.from('openssh-key-v1\0\0\0\0\x04none\0\0\0\x04none\0\0\0\0\0\0\0\x01').toString('base64') + '\n-----END OPENSSH PRIVATE KEY-----\n' };
  const result = check('SEC-03', world(t, { home, project: { 'ask.sh': 'ssh -i "$HOME/.ssh/robot" x\n', 'other.sh': '.ssh/robot_old\n' } }));
  assert.deepEqual([result.status, result.detail], ['fail', ['~/.ssh/robot  used by ask.sh']]);
});

test('a folder behind its remote is told, one without a remote is not', (t) => {
  const { root } = world(t);
  const run = (...args) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, stdio: 'pipe' });
  run('init', '-q', '-b', 'main');
  run('commit', '-q', '--allow-empty', '-m', 'one');
  assert.equal(commitsBehind(root), 0);
  run('checkout', '-q', '-b', 'there');
  run('commit', '-q', '--allow-empty', '-m', 'two');
  run('checkout', '-q', 'main');
  run('branch', '-q', '--set-upstream-to=there');
  assert.equal(commitsBehind(root), 1);
});

test('SEC-08: a project without a server has no way in to lose, and no key of another project is named', (t) => {
  const result = check('SEC-08', world(t, { home: { '.ssh/id_other': 'x\n' }, project: { 'wrangler.jsonc': '{ "name": "shop" }\n', 'a.js': '1\n' } }));
  assert.deepEqual([result.status, result.detail], ['not applicable', []]);
});
