// What the first run on a second, different project got wrong (2026-12-26). Each case was a wrong or an unclear finding there.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { audit } from '../src/audit.js';
import { toBrief, toText } from '../src/report.js';
import { bait, check, commitAll, git, world } from './helpers.js';

const key = bait.plain('a key');
const env = `API_KEY=${key}\n`;
const NO_PASSPHRASE = `-----BEGIN OPENSSH PRIVATE KEY-----\n${Buffer.from('openssh-key-v1\0\0\0\0\x04none\0\0\0\x04none\0\0\0\0\0\0\0\x01').toString('base64')}\n-----END OPENSSH PRIVATE KEY-----\n`;

test('SEC-09: a list of production keys in the project counts like the secrets of a workflow', (t) => {
  const deploy = '.github/workflows/deploy.yml';
  const viaSsh = `on: push\njobs:\n  deploy:\n    steps:\n      - run: ssh me@host ./deploy.sh\n        env:\n          K: \${{ secrets.VPS_SSH_KEY }}\n          H: \${{ secrets.VPS_HOST }}\n`;
  const listed = check('SEC-09', world(t, { project: { '.env': env, [deploy]: viaSsh, 'deploy/.env.production.example': 'API_KEY=\nSITE_URL=\n' } }));
  assert.deepEqual([listed.status, listed.found], ['yours to check', ['API_KEY']]);
  assert.match(listed.note, /^deploy\/\.env\.production\.example lists keys of the same names/);
  const onServer = check('SEC-09', world(t, { project: { '.env': env, [deploy]: viaSsh } }));
  assert.deepEqual([onServer.status, onServer.found], ['yours to check', ['API_KEY']]);
  assert.match(onServer.note, /only what opens the server/);
});

test('SEC-01: the settings file of a PHP program is read, its sample is not', (t) => {
  const config = (password, phrase) => `<?php\ndefine( 'DB_NAME', 'shop' );\ndefine( 'DB_PASSWORD', '${password}' );\ndefine('AUTH_KEY', '${phrase}');\n`;
  const real = check('SEC-01', world(t, { project: { 'old/wp-config.php': config(key, bait.plain('salt')) } }));
  assert.deepEqual([real.status, real.found], ['fail', ['old/wp-config.php:3  DB_PASSWORD', 'old/wp-config.php:4  AUTH_KEY']]);
  for (const project of [{ 'wp-config-sample.php': config(key, key) }, { 'wp-config.php': config('password_here', 'впишите сюда уникальную фразу') }]) assert.equal(check('SEC-01', world(t, { project })).status, 'pass');
});

test('SEC-01: a key inside a copied program is said to be perhaps not the owner’s', (t) => {
  const result = check('SEC-01', world(t, { project: { 'old/wp-content/plugins/maps/maps.php': `x('${bait.github('theirs')}');\n`, 'src/a.js': `x('${bait.github('ours')}');\n` } }));
  assert.equal(result.found.length, 2);
  assert.deepEqual(result.detail.map((line) => line.split('  ')[0]), ['old/wp-content/plugins/maps/maps.php']);
});

test('a key is said to be used only by files of the project, not by what git ignores', (t) => {
  const dirs = world(t, { project: { '.env': env, '.gitignore': '.env\n.reviews/\n', '.reviews/one.js': 'API_KEY\n', 'notes/change.diff': '+API_KEY\n', 'src/mail.js': 'send(process.env.API_KEY);\n' } });
  git(dirs.root, 'init', '-q', '-b', 'main');
  assert.deepEqual(check('SEC-01', dirs).detail, ['.env:1  API_KEY', 'API_KEY  used by src/mail.js']);
});

test('SEC-01: a key that only this machine holds does not hold level 1, one that git holds or held does', (t) => {
  const at = (ignore, commit) => {
    const dirs = world(t, { project: { '.dev.vars': `API_KEY=${bait.plain('dev')}\n`, '.gitignore': ignore } });
    git(dirs.root, 'init', '-q', '-b', 'main');
    if (commit) {
      git(dirs.root, 'add', '-f', '.dev.vars');
      git(dirs.root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'x');
      git(dirs.root, 'rm', '-q', '--cached', '.dev.vars');
    }
    return [check('SEC-01', dirs), check('SEC-17', dirs, { machine: true })];
  };
  const [local, reach] = at('.dev.vars\n');
  assert.deepEqual([local.status, local.note, local.detail], ['pass', '1 filled key lies only in local files that git ignores and never held: SEC-17 weighs them', ['.dev.vars:1  API_KEY', 'API_KEY  no program here was seen to use it. A name can be put together in the code, so ask who set it before the line goes']]);
  assert.deepEqual([reach.status, reach.level, reach.detail], ['fail', 2, ['.dev.vars:1  API_KEY']]);
  assert.equal(at('\n')[0].status, 'fail', 'git does not ignore it');
  assert.equal(at('.dev.vars\n', true)[0].status, 'fail', 'git held it once');
});

test('SEC-08: a server written as an address gets the name from the SSH settings, and only its keys are shown', (t) => {
  const home = { '.ssh/config': 'Host shop-prod 10.1.2.3\n  HostName 10.1.2.3\n  IdentityFile ~/.ssh/shop\nHost blog\n  HostName 10.9.9.9\n  IdentityFile ~/.ssh/blog\n', '.ssh/shop': NO_PASSPHRASE, '.ssh/blog': NO_PASSPHRASE, '.ssh/spare': NO_PASSPHRASE };
  const result = check('SEC-08', world(t, { home, project: { 'README.md': 'Log in: ssh deploy@10.1.2.3\n' } }));
  assert.deepEqual(result.found, ['server shop-prod, named in README.md']);
  assert.deepEqual(result.detail, ['~/.ssh/shop  without a passphrase, the key of shop-prod in ~/.ssh/config', '~/.ssh/spare  without a passphrase']);
  assert.ok(!JSON.stringify(result).includes('10.1.2.3'));
});

const gh = (accounts, answers) => `#!/bin/sh
if [ "$*" = "auth status" ]; then
${accounts.map(([name, active, scopes]) => `  echo "  ✓ Logged in to github.com account ${name} (keyring)"\n  echo "  - Active account: ${active}"${scopes ? `\n  echo "  - Token scopes: ${scopes}"` : ''}`).join('\n')}
  exit 0
fi
case "$*" in
${Object.entries(answers).map(([path, body]) => `  "api --hostname github.com --method GET ${path}") echo '${body}';;`).join('\n')}
  *) echo '{"message":"Not Found","status":"404"}'; exit 1;;
esac
`;

function withGh(t, script, project = { 'a.js': '1\n' }) {
  const dirs = world(t, { project, home: { 'bin/gh': script } });
  commitAll(dirs.root);
  git(dirs.root, 'remote', 'add', 'origin', 'git@github.com:acme/shop.git');
  chmodSync(join(dirs.home, 'bin/gh'), 0o755);
  const before = process.env.PATH;
  process.env.PATH = `${dirs.home}/bin:${before}`;
  try {
    return audit({ ...dirs, machine: true, github: true });
  } finally {
    process.env.PATH = before;
  }
}
const one = (result, id) => result.results.find((r) => r.id === id);

test('SEC-04: a sign-in that GitHub shows no such repository cannot write to it, and the report says who asked', (t) => {
  const alone = one(withGh(t, gh([['owner', true, null]], {})), 'SEC-04');
  assert.deepEqual([alone.status, alone.detail], ['pass', ['gh, account owner  its token does not reach acme/shop: GitHub shows it no such repository']]);
  const two = one(withGh(t, gh([['owner', true, null], ['other', false, "'repo'"]], {})), 'SEC-04');
  assert.deepEqual([two.status, two.found], ['not checked', ['gh, account other  repo; whether it can write to this repository is not known: GitHub was asked as owner, and that sign-in does not see acme/shop']]);
  assert.deepEqual(two.detail, alone.detail);
  const seen = one(withGh(t, gh([['owner', true, null]], { 'repos/acme/shop': '{"default_branch":"main"}' })), 'SEC-04');
  assert.deepEqual([seen.status, seen.found], ['not checked', ['gh, account owner']]);
});

test('a question that GitHub left open names the sign-in that asked', (t) => {
  const deploy = 'on:\n  push:\n    branches: [main]\n  workflow_dispatch:\n    inputs:\n      ref:\n        required: true\njobs:\n  deploy:\n    steps:\n      - run: scp -r dist me@host:/srv\n';
  const result = withGh(t, gh([['owner', true, null]], {}), { '.github/workflows/deploy.yml': deploy });
  for (const id of ['PIPE-03', 'PIPE-05']) assert.match(one(result, id).note, /asked as owner, the account that gh uses now, and that sign-in is shown no repository acme\/shop\. Its token names no rights of its own.*add acme\/shop to it at https:\/\/github\.com\/settings\/personal-access-tokens\. Or sign in with an account that reads it: gh auth login\. Then run again\.$/, id);
  const two = withGh(t, gh([['owner', true, "'repo'"], ['other', false, "'repo'"]], {}), { '.github/workflows/deploy.yml': deploy });
  assert.match(one(two, 'PIPE-03').note, /no repository acme\/shop\. Switch to an account that reads it: gh auth switch --user other\. Then run again\.$/);
  assert.match(one(result, 'DEL-02').detail.join(), /last started by hand is not known\. GitHub was asked as owner/);
});

test('the plain report does not say that agents failed when none has read anything', (t) => {
  const settings = { enabledPlugins: { 'helper@market': true } };
  const text = toText(audit({ ...world(t, { home: { '.claude/settings.json': settings } }), machine: true }));
  assert.match(text, /Does one of these plugins or skills do something dangerous\? Agents can read this for you/);
  assert.doesNotMatch(text, /Agents could not settle/);
});

test('a task of this machine is said to be no part of the project', (t) => {
  const plist = '<plist><dict><key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string><string>cd {PROJECT} && claude -p "go" --dangerously-skip-permissions</string></array></dict></plist>\n';
  const dirs = world(t, { home: { 'Library/LaunchAgents/night.plist': plist } });
  for (const id of ['SEC-18', 'FLEET-01']) assert.match(check(id, dirs).detail.join(), /belongs to this machine, not to this project/, id);
});

test('a task of this machine for another folder is not shown here', (t) => {
  const plist = '<plist><dict><key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string><string>cd ~/videos && claude -p "go" --dangerously-skip-permissions</string></array></dict></plist>\n';
  const dirs = world(t, { home: { 'Library/LaunchAgents/night.plist': plist } });
  assert.equal(check('SEC-18', dirs).status, 'pass');
  assert.deepEqual([check('FLEET-01', dirs).status, check('FLEET-01', dirs).found], ['yours to check', []]);
});

test('SEC-16 does not ask about the plugin that this audit runs from, whatever its version', (t) => {
  const itself = join(import.meta.dirname, '..');
  const dirs = world(t, { home: { '.claude/settings.json': { enabledPlugins: { 'audit@market': true, 'helper@market': true } }, 'copy/hooks/hooks.json': { hooks: { SessionStart: [] } } } });
  const at = (commit) => {
    writeFileSync(join(dirs.home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'audit@market': [{ installPath: itself, gitCommitSha: commit, version: commit }], 'helper@market': [{ installPath: join(dirs.home, 'copy'), version: '1.0.0' }] } }));
    return check('SEC-16', dirs);
  };
  mkdirSync(join(dirs.home, '.claude/plugins'));
  const first = at('aaaa');
  assert.deepEqual(first.found, ['~/.claude/settings.json  helper@market 1.0.0']);
  assert.match(first.detail.join(), /audit@market: this audit runs from it/);
  assert.equal(at('bbbb').evidence, first.evidence);
  writeFileSync(join(dirs.home, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'audit@market': true } }));
  assert.deepEqual([at('cccc').status, at('cccc').note], ['pass', 'audit@market: this audit runs from it, so it is not asked about']);
});

test('the report explains its directions and levels to somebody who sees it for the first time', (t) => {
  const result = audit({ ...world(t), machine: true });
  assert.match(toText(result), /What can an agent reach: keys, servers, production\? Now: /);
  assert.match(toText(result), /Levels go from 0 to 2, higher is safer/);
  const { legend } = JSON.parse(toBrief(result));
  assert.deepEqual(Object.keys(legend.directions), ['security', 'isolation', 'pipeline', 'delivery', 'fleet']);
  for (const { asks, levels } of Object.values(legend.directions)) assert.ok(asks.endsWith('?') && levels.length === 3);
});

test('DEL-01: a hosting service that built the newest commit is seen on GitHub, and nobody is asked', (t) => {
  const project = { 'wrangler.jsonc': '{ "name": "shop" }\n', 'a.js': '1\n' };
  const runs = (list) => ({ 'repos/acme/shop': '{"default_branch":"main"}', 'repos/acme/shop/commits/main/check-runs?per_page=100': JSON.stringify({ check_runs: list }) });
  const sha = 'a'.repeat(40);
  const built = one(withGh(t, gh([['owner', true, null]], runs([{ app: { slug: 'github-actions' }, head_sha: sha, conclusion: 'failure' }, { app: { slug: 'cloudflare-workers-and-pages' }, head_sha: sha, conclusion: 'success' }])), project), 'DEL-01');
  assert.deepEqual([built.status, built.note, built.question], ['pass', 'Cloudflare built commit aaaaaaa of main by itself', undefined]);
  // The same answer of GitHub shows that the hosting service did not wait for a check that ended red.
  const red = (name) => one(withGh(t, gh([['owner', true, null]], runs([{ app: { slug: 'github-actions' }, name, head_sha: sha, conclusion: 'failure' }, { app: { slug: 'cloudflare-workers-and-pages' }, head_sha: sha, conclusion: 'success' }])), project), 'PIPE-01');
  assert.deepEqual([red('build').status, red('build').found], ['fail', ['Cloudflare built commit aaaaaaa of main  although the check build ended red']]);
  // With the latest commits a habit is told from one bad day: the newest is green here, an older one was red.
  const other = 'b'.repeat(40);
  const cloudflare = (head) => ({ app: { slug: 'cloudflare-workers-and-pages' }, head_sha: head, conclusion: 'success' });
  const actions = (head, conclusion) => ({ app: { slug: 'github-actions' }, name: 'build', head_sha: head, conclusion });
  const past = one(withGh(t, gh([['owner', true, null]], {
    ...runs([actions(sha, 'success'), cloudflare(sha)]),
    'repos/acme/shop/commits?sha=main&per_page=12': JSON.stringify([{ sha }, { sha: other }]),
    [`repos/acme/shop/commits/${sha}/check-runs?per_page=100`]: JSON.stringify({ check_runs: [actions(sha, 'success'), cloudflare(sha)] }),
    [`repos/acme/shop/commits/${other}/check-runs?per_page=100`]: JSON.stringify({ check_runs: [actions(other, 'failure'), cloudflare(other)] }),
  }), project), 'PIPE-01');
  assert.deepEqual([past.status, past.found, past.detail[0]], ['fail', ['Cloudflare builds main  also when a check ended red'], 'Cloudflare: 1 of the last 2 commits that it built had a red check, the latest is bbbbbbb (build)']);
  assert.notEqual(one(withGh(t, gh([['owner', true, null]], runs([{ app: { slug: 'github-actions' }, name: 'build', head_sha: sha, conclusion: 'success' }, { app: { slug: 'cloudflare-workers-and-pages' }, head_sha: sha, conclusion: 'success' }])), project), 'PIPE-01').status, 'fail', 'green checks prove no failure');
  const none = one(withGh(t, gh([['owner', true, null]], runs([{ app: { slug: 'github-actions' }, head_sha: sha, conclusion: 'success' }])), project), 'DEL-01');
  assert.deepEqual([none.status, Boolean(none.question)], ['not checked', true]);
  assert.equal(one(withGh(t, gh([['owner', true, null]], {}), project), 'DEL-01').status, 'not checked', 'GitHub gave no answer');
});

test('FLEET-01: a workflow that only GitHub has was not read, and a schedule that ran is dated', (t) => {
  const night = 'on:\n  schedule:\n    - cron: "0 3 * * *"\njobs:\n  a:\n    timeout-minutes: 10\n    steps:\n      - run: claude -p "work" --max-turns 5\n';
  const project = { '.github/workflows/night.yml': night };
  const github = (paths) => ({
    'repos/acme/shop/actions/workflows?per_page=100': JSON.stringify({ workflows: paths.map((path) => ({ path, state: 'active' })) }),
    'repos/acme/shop/actions/runs?event=schedule&per_page=50': JSON.stringify({ workflow_runs: [{ path: '.github/workflows/night.yml', created_at: '2026-12-27T03:00:00Z' }, { path: '.github/workflows/night.yml', created_at: '2026-12-20T03:00:00Z' }] }),
  });
  const same = one(withGh(t, gh([['owner', true, null]], github(['.github/workflows/night.yml', 'dynamic/dependabot/dependabot-updates'])), project), 'FLEET-01');
  assert.deepEqual([same.status, same.detail], ['yours to check', ['.github/workflows/night.yml  last ran on a schedule on 2026-12-27']]);
  const more = one(withGh(t, gh([['owner', true, null]], github(['.github/workflows/night.yml', '.github/workflows/agent.yml'])), project), 'FLEET-01');
  assert.deepEqual([more.status, more.found, more.question], ['not checked', ['.github/workflows/agent.yml'], undefined]);
});
