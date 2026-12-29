import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { describeProtection, repositoryOf } from '../src/collect/protection.js';
import { parseYaml } from '../src/collect/yaml.js';
import { rest } from '../src/checks/pipeline.js';
import { bait, check, commitAll, world } from './helpers.js';

const cases = (id, table) => {
  for (const [name, project, expected, home] of table) test(`${id}: ${name}`, (t) => assert.equal(check(id, world(t, { project, home })).status, expected));
};
const flow = (jobs, head = 'on:\n  push:\n    branches: [main]\npermissions:\n  contents: read\n') => ({ '.github/workflows/deploy.yml': `name: Ship\n${head}jobs:\n${jobs}` });
const job = (id, steps, more = '') => `  ${id}:\n    runs-on: ubuntu-latest\n${more}    steps:\n${steps.map((s) => `      - ${s}\n`).join('')}`;
const manifest = { 'package.json': { scripts: { lint: 'eslint .', types: 'tsc --noEmit', test: 'vitest', all: 'npm run lint && npm run types && npm test', soft: 'npm run all || true' } }, 'tsconfig.json': '{}' };
const SHIP = 'run: scp -r dist me@host:/srv';

test('the reader understands what workflows use, and refuses the rest', () => {
  const tree = parseYaml('on: { push: { branches: [main, "a b"] } } # why\nenv:\n  A: "x # y"\njobs:\n  a:\n    steps:\n    - run: |\n        one\n          two # kept\n    - name: >-\n        folded\n        text\n      run: echo "a: b"\n    -\n      uses: x/y@v1\n');
  assert.deepEqual(tree.on.push.branches, ['main', 'a b']);
  assert.equal(tree.env.A, 'x # y');
  assert.equal(tree.jobs.a.steps[0].run.trimEnd(), 'one\n  two # kept');
  assert.equal(tree.jobs.a.steps[1].run, 'echo "a: b"');
  assert.equal(tree.jobs.a.steps[2].uses, 'x/y@v1');
  const started = Date.now();
  assert.throws(() => parseYaml(`a${' b'.repeat(500_000)}`), { code: 'YAML' });
  assert.ok(Date.now() - started < 1_000);
  for (const text of ['a: &x 1', 'a: *x', 'a:\n\tb: 1', 'a: [1, 2', '<<: x']) assert.throws(() => parseYaml(text), { code: 'YAML' }, text);
});

const CI = { '.github/workflows/ci.yml': `name: CI\non: push\njobs:\n${job('checks', ['run: npm run all'])}` };
const AFTER_CI = 'on:\n  workflow_run:\n    workflows: [CI]\n';
const BY_HAND = 'on:\n  workflow_dispatch:\n';
const BACK = 'run: scp -r /srv/releases/previous me@host:/srv';
const CHECKED = flow(job('ship', ['run: npm run all', SHIP]));
const back = (steps, head = BY_HAND) => ({ '.github/workflows/rollback.yml': `name: Rollback\n${head}permissions: {}\njobs:\n${job('rollback', steps)}` });
cases('PIPE-01', [
  ['no workflows', {}, 'not applicable'],
  ['a deploy with no checks', { ...manifest, ...flow(job('ship', [SHIP])) }, 'fail'],
  ['checks before it in the same job', { ...manifest, ...flow(job('ship', ['run: npm run all', SHIP])) }, 'pass'],
  ['checks after it', { ...manifest, ...flow(job('ship', [SHIP, 'run: npm run all'])) }, 'fail'],
  ['checks beside it, not waited for', { ...manifest, ...flow(job('checks', ['run: npm run all']) + job('ship', [SHIP])) }, 'fail'],
  ['checks it needs', { ...manifest, ...flow(job('checks', ['run: npm run all']) + job('ship', [SHIP], '    needs: checks\n')) }, 'pass'],
  ['checks it needs through another job', { ...manifest, ...flow(job('checks', ['run: npm run all']) + job('build', ['run: ls'], '    needs: [checks]\n') + job('ship', [SHIP], '    needs: [build]\n')) }, 'pass'],
  ['starts even after red checks', { ...manifest, ...flow(job('checks', ['run: npm run all']) + job('ship', [SHIP], '    needs: checks\n    if: always()\n')) }, 'fail'],
  ['starts after red checks two jobs away', { ...manifest, ...flow(job('checks', ['run: npm run all']) + job('build', ['run: ls'], '    needs: checks\n    if: always()\n') + job('ship', [SHIP], '    needs: build\n')) }, 'fail'],
  ['checks whose failure is ignored', { ...manifest, ...flow(job('checks', ['run: npm run soft']) + job('ship', [SHIP], '    needs: checks\n')) }, 'fail'],
  ['a check step that may fail', { ...manifest, ...flow(job('ship', ['run: npm run all\n        continue-on-error: true', SHIP])) }, 'fail'],
  ['a check step that may be skipped', { ...manifest, ...flow(job('ship', ["run: npm run all\n        if: github.actor != 'x'", SHIP])) }, 'not checked'],
  ['a check step that runs in any case', { ...manifest, ...flow(job('ship', ['run: npm run all\n        if: ${{ !cancelled() }}', SHIP])) }, 'pass'],
  ['a script of the same name in another package', { 'package.json': { scripts: { all: 'echo later' } }, 'web/package.json': manifest['package.json'], ...flow(job('ship', ['run: npm run all', SHIP])) }, 'fail'],
  ['the scripts of all packages', { 'package.json': { scripts: { all: 'npm run --workspaces all' } }, 'web/package.json': manifest['package.json'], ...flow(job('ship', ['run: npm run all', SHIP])) }, 'pass'],
  ['one package by its folder', { 'package.json': {}, 'web/package.json': manifest['package.json'], ...flow(job('ship', ['run: npm run all -w web', SHIP])) }, 'pass'],
  ['a step in a folder', { 'package.json': {}, 'web/package.json': manifest['package.json'], ...flow(job('ship', ['run: npm run all\n        working-directory: ./web', SHIP])) }, 'pass'],
  ['a change of folder', { 'package.json': {}, 'web/package.json': manifest['package.json'], ...flow(job('ship', ['run: cd web && npm run all', SHIP])) }, 'pass'],
  ['one kind missing', { ...manifest, ...flow(job('ship', ['run: npm run lint && npm test', SHIP])) }, 'fail'],
  ['types are not asked of plain JavaScript', { 'package.json': manifest['package.json'], ...flow(job('ship', ['run: npm run lint && npm test', SHIP])) }, 'pass'],
  ['a command nobody can look into', { ...manifest, ...flow(job('ship', ['run: make check', SHIP])) }, 'not checked'],
  ['a shell file it can look into', { ...manifest, 'ci.sh': 'npm run all\n', ...flow(job('ship', ['run: ./ci.sh', SHIP])) }, 'pass'],
  ['naming the tools is not running them', { ...manifest, ...flow(job('ship', ['run: echo eslint tsc vitest', SHIP])) }, 'fail'],
  ['a file that cannot be read', { ...manifest, '.github/workflows/a.yml': 'jobs: &x\n  a: 1\n' }, 'not checked'],
  ['another CI', { '.gitlab-ci.yml': 'a: 1\n' }, 'not checked'],
  ['another workflow that must be green first', { ...manifest, ...CI, ...flow(job('ship', [SHIP], "    if: github.event.workflow_run.conclusion == 'success'\n"), AFTER_CI) }, 'pass'],
  ['another workflow, red or green', { ...manifest, ...CI, ...flow(job('ship', [SHIP]), AFTER_CI) }, 'fail'],
  ['a rollback that a person starts and that takes no code', { ...manifest, ...CHECKED, ...back([BACK]) }, 'pass'],
  ['a rollback that a push starts', { ...manifest, ...CHECKED, ...back([BACK], 'on:\n  push:\n    branches: [main]\n') }, 'fail'],
  ['a rollback that a schedule starts too', { ...manifest, ...CHECKED, ...back([BACK], 'on:\n  workflow_dispatch:\n  schedule:\n    - cron: "0 3 * * *"\n') }, 'fail'],
  ['a rollback that takes the code', { ...manifest, ...CHECKED, ...back(['uses: actions/checkout@v4', BACK]) }, 'fail'],
  ['a rollback that clones the code', { ...manifest, ...CHECKED, ...back(['run: git clone https://example.com/a.git', BACK]) }, 'fail'],
  ['a deploy that a person starts is still a deploy', { ...manifest, ...flow(job('ship', [SHIP]), BY_HAND) }, 'fail'],
]);

const deps = { dependencies: { a: '^1.0.0' } };
cases('PIPE-02', [
  ['nothing to install', {}, 'not applicable'],
  ['no lockfile', { 'package.json': deps }, 'fail'],
  ['a lockfile', { 'package.json': deps, 'package-lock.json': '{}' }, 'pass'],
  ['a workspace under a lockfile', { 'package.json': deps, 'package-lock.json': '{}', 'web/package.json': deps }, 'pass'],
  ['a folder outside of the lockfile', { 'package.json': {}, 'web/package.json': deps, 'web/yarn.lock': '', 'api/package.json': deps }, 'fail'],
  ['two managers', { 'package.json': deps, 'package-lock.json': '{}', 'yarn.lock': '' }, 'fail'],
  ['CI that may change the versions', { 'package.json': deps, 'package-lock.json': '{}', ...flow(job('a', ['run: npm install'])) }, 'fail'],
  ['CI that installs one tool', { 'package.json': deps, 'package-lock.json': '{}', ...flow(job('a', ['run: npm ci && npm install -g thing@1.0.0'])) }, 'pass'],
  ['another language', { 'go.mod': 'module x\n' }, 'not checked'],
]);
test('PIPE-02: a lockfile that git ignores does not count', (t) => {
  const dirs = world(t, { project: { 'package.json': deps, '.gitignore': 'package-lock.json\n' } });
  commitAll(dirs.root);
  writeFileSync(join(dirs.root, 'package-lock.json'), '{}');
  assert.equal(check('PIPE-02', dirs).status, 'fail');
});

const SHA = 'a'.repeat(40);
const STRANGERS_BRANCH = 'uses: actions/checkout@v7\n        with:\n          ref: ${{ github.event.pull_request.head.sha }}';
cases('PIPE-04', [
  ['a tag of a stranger’s action', flow(job('a', ['uses: x/y@v1'])), 'fail'],
  ['a commit', flow(job('a', [`uses: x/y@${SHA} # v1`])), 'pass'],
  ['a tag held by the lockfile of GitHub Actions', { ...flow(job('a', ['uses: x/y@v1.0.0'])), '.github/workflows/actions.lock': "version: 'v0.0.3'\nworkflows:\n  .github/workflows/deploy.yml:\n    - 'x/y@v1.0.0'\n" }, 'pass'],
  ['actions of GitHub and of the project', flow(job('a', ['uses: actions/checkout@v7', 'uses: ./.github/actions/a'])), 'pass'],
  ['a title in a command', flow(job('a', ['run: echo "${{ github.event.issue.title }}"'])), 'fail'],
  ['a commit message in a command', flow(job('a', ['run: echo "${{ github.event.head_commit.message }}"'])), 'fail'],
  ['a branch name in a command', flow(job('a', ['run: echo "${{ github.head_ref }}"'])), 'fail'],
  ['the name of the project in a command', flow(job('a', ['run: echo ${{ github.event.repository.name }} ${{ github.ref_name }}'])), 'pass'],
  ['a branch of a stranger’s run', flow(job('a', ['run: echo ${{ github.event.workflow_run.head_branch }}'])), 'fail'],
  ['a title through a variable', flow(job('a', ['run: echo "$T"\n        env:\n          T: ${{ github.event.issue.title }}'])), 'pass'],
  ['a number in a command', flow(job('a', ['run: echo ${{ github.event.pull_request.number }} ${{ github.sha }}'])), 'pass'],
  ['a stranger’s branch with secrets', flow(job('a', [STRANGERS_BRANCH]), 'on: pull_request_target\npermissions: {}\n'), 'fail'],
  ['a stranger’s branch without secrets', flow(job('a', [STRANGERS_BRANCH]), 'on: pull_request\npermissions: {}\n'), 'pass'],
  ['no permissions and a secret', flow(job('a', ['run: ls\n        env:\n          A: ${{ secrets.A }}']), 'on: push\n'), 'fail'],
  ['no permissions, no secret and no stranger: a trifle', flow(job('a', ['run: ls']), 'on: push\n'), 'pass'],
  ['permissions of each job', flow(job('a', ['run: ls'], '    permissions:\n      contents: read\n'), 'on: push\n'), 'pass'],
]);

test('GitHub’s answer about a branch is read carefully', () => {
  const classic = (contexts) => ({ body: { protected: true, protection: { enabled: true, required_status_checks: { contexts } } } });
  const open = { body: { protected: false } };
  assert.equal(describeProtection(open, { body: [] }).strength, 'none');
  assert.equal(describeProtection(open, { body: [{ type: 'deletion' }] }).strength, 'none');
  assert.equal(describeProtection(open, { body: [{ type: 'pull_request', parameters: { require_code_owner_review: true } }] }).ownersReview, true);
  assert.equal(describeProtection(classic(['ci']), { body: [] }).strength, 'checks');
  assert.equal(describeProtection(classic([]), { body: [] }).strength, 'some');
  assert.deepEqual(describeProtection(open, { failed: true, body: { message: 'Upgrade to GitHub Pro or make this repository public' } }), { strength: 'none', ownersReview: false, noPlan: true });
  assert.equal(describeProtection({ failed: true, body: { message: 'Not Found' } }, { failed: true, body: { message: 'Not Found' } }), null);
  assert.equal(describeProtection(open, { failed: true }), null);
});

test('only a repository on github.com is asked about', (t) => {
  const { home } = world(t, { home: { '.ssh/config': 'Host work\n  HostName gitlab.example.org\nHost gh-me other\n  HostName github.com\n' } });
  for (const url of ['git@github.com:a/b.git', 'https://github.com/a/b', 'https://x:y@github.com/a/b.git', 'gh-me:a/b.git', 'ssh://git@github.com:22/a/b.git']) assert.equal(repositoryOf(url, home), 'a/b', url);
  for (const url of ['git@work:a/b.git', 'https://gitlab.com/a/b', '/srv/a/b', 'git@github.com:a/..', '-oProxyCommand=x:a/b']) assert.equal(repositoryOf(url, home), null, url);
});

test('PIPE-03 and PIPE-05: the verdict follows the protection', () => {
  const run = (id, facts) => rest.find((c) => c.id === id).run({ looked: { github: true }, pipeline: { broken: [], pushed: ['d.yml'], judges: ['d.yml'], owners: true }, ...facts }).status;
  const branch = (strength, ownersReview = false) => ({ protection: [{ name: 'main', strength, ownersReview }] });
  assert.deepEqual(['none', 'some', 'checks'].map((s) => run('PIPE-03', branch(s))), ['fail', 'not checked', 'pass']);
  // A paid plan is spoken of only when GitHub said that this one is in the way.
  for (const [noPlan, said] of [[true, true], [false, false]]) {
    const facts = { pipeline: { pushed: ['a.yml'], judges: ['a.yml'], owners: false }, looked: { github: true }, protection: [{ name: 'main', strength: 'none', noPlan }] };
    for (const id of ['PIPE-03', 'PIPE-05']) assert.equal(/paid plan/.test(rest.find((c) => c.id === id).run(facts).nextToo ?? ''), said, id);
  }
  assert.equal(run('PIPE-03', { protection: null }), 'not checked');
  assert.equal(run('PIPE-03', { looked: { github: false } }), 'not checked');
  assert.equal(run('PIPE-05', branch('none')), 'fail');
  assert.equal(run('PIPE-05', branch('checks')), 'not checked');
  assert.equal(run('PIPE-05', branch('checks', true)), 'pass');
});

cases('DEL-01', [
  ['a deploy in a workflow', flow(job('ship', [SHIP])), 'pass'],
  ['a deploy by hand', { 'package.json': { scripts: { deploy: 'rsync -a dist/ me@host:/srv' } } }, 'fail'],
  ['a hosting service', { 'vercel.json': '{}' }, 'not checked'],
  ['nothing', {}, 'not checked'],
  ['a workflow that only tests', { ...manifest, ...CI }, 'not checked'],
]);
test('DEL-02 and DEL-03 are left to the owner without a pass when a trial cannot be seen', (t) => {
  const dirs = world(t, { project: { 'rollback.sh': 'x\n', 'deploy/backup/run.sh': 'x\n', 'old-backup-2020/site/a.js': 'x\n' } });
  assert.deepEqual([check('DEL-02', dirs).status, check('DEL-02', dirs).found], ['yours to check', ['rollback.sh']]);
  assert.deepEqual([check('DEL-03', dirs).status, check('DEL-03', dirs).found], ['yours to check', ['deploy/backup/run.sh']]);
});

test('DEL-02: no rollback is a failure only when something is deployed from here', (t) => {
  const dirs = world(t, { project: { ...flow(job('ship', [SHIP])) } });
  assert.equal(check('DEL-02', dirs).status, 'fail');
  assert.equal(check('DEL-02', world(t)).status, 'not applicable');
  const hosted = check('DEL-02', world(t, { project: { 'wrangler.jsonc': '{}' } }));
  assert.deepEqual([hosted.status, hosted.found], ['yours to check', ['wrangler.jsonc']]);
  assert.match(hosted.note, /^Cloudflare deploys this and keeps the earlier versions/);
  assert.match(hosted.step, /npx wrangler rollback/);
});
test('DEL-02: GitHub tells whether the rollback ever ran', () => {
  const run = (day) => rest.find((c) => c.id === 'DEL-02').run({ pipeline: { rollback: ['.github/workflows/rollback.yml'], deploys: [{}], platform: [], broken: [], truncated: false }, rollbackRuns: new Map([['.github/workflows/rollback.yml', day]]) });
  assert.equal(run('').status, 'fail');
  assert.deepEqual([run('2026-12-01').status, run('2026-12-01').note], ['pass', '.github/workflows/rollback.yml  last ended well on 2026-12-01, started by hand']);
  assert.deepEqual([run(null).status, run(null).detail], ['yours to check', []]);
});

test('DEL-03: a key on this machine that opens the copies is a failure, any other is not', (t) => {
  const conf = (name) => ({ '.config/rclone/rclone.conf': `[${name}]\ntype = drive\ntoken = {"access_token":"${bait.plain('drive')}"}\n` });
  const project = { 'deploy/backup/run.sh': 'REMOTE="${REMOTE:-gdrive:copies}"\nrclone copy x "$REMOTE"\n' };
  const at = (home) => check('DEL-03', world(t, { project, home }));
  assert.deepEqual([at(conf('gdrive')).status, at(conf('gdrive')).found.length], ['fail', 1]);
  assert.equal(at(conf('music')).status, 'yours to check');
  assert.equal(at({}).status, 'yours to check');
});

const ACTION = 'uses: anthropics/claude-code-action@v1\n        with:\n          claude_args: "--max-turns 5"';
cases('FLEET-01', [
  ['nobody runs an agent, as far as is seen', {}, 'yours to check'],
  ['a task of this machine with no limits', {}, 'fail', { 'Library/LaunchAgents/a.plist': '<array><string>/bin/claude</string>\n<string>-p</string><string>work</string></array><key>WorkingDirectory</key><string>{PROJECT}</string>' }],
  ['a task of this machine for another project', {}, 'yours to check', { 'Library/LaunchAgents/a.plist': '<array><string>/bin/claude</string>\n<string>-p</string><string>work</string></array><key>WorkingDirectory</key><string>{PROJECT}-other</string>' }],
  ['a task of this machine that names no folder', {}, 'yours to check', { 'Library/LaunchAgents/a.plist': '<array><string>/bin/claude</string>\n<string>-p</string><string>work</string></array>' }],
  ['a task whose script goes into this project', {}, 'fail', { 'Library/LaunchAgents/a.plist': '<array><string>{PROJECT}/../home/night.sh</string></array>', 'night.sh': 'cd {PROJECT}\nclaude -p work\n' }],
  ['a task of this machine for something else', {}, 'yours to check', { 'Library/LaunchAgents/a.plist': '<array><string>/bin/ls</string></array>' }],
  ['a run with no limits', { 'night.sh': 'claude -p "work"\n' }, 'fail'],
  ['only turns are limited', { 'night.sh': 'claude -p "work" --max-turns 9\n' }, 'fail'],
  ['both are limited', { 'night.sh': 'timeout 600 claude -p "work" \\\n  --max-turns 9\n' }, 'yours to check'],
  ['an interactive session', { 'dev.sh': 'claude --resume\n' }, 'yours to check'],
  ['the action with limits', flow(job('a', [ACTION], '    timeout-minutes: 10\n')), 'yours to check'],
  ['the action without a time limit', flow(job('a', [ACTION])), 'fail'],
]);
cases('FLEET-02', [
  ['nothing', {}, 'fail'],
  ['an empty file', { 'CLAUDE.md': '\n' }, 'fail'],
  ['instructions', { 'AGENTS.md': 'Run npm ci.\n' }, 'pass'],
]);

const deny = (rule) => ({ permissions: { deny: [rule] } });
const ONE = { '.claude/settings.json': deny('Bash(terraform *)') };
const TWO = { '.claude/settings.json': deny('Bash(ssh *)') };
cases('FLEET-03', [
  ['no guards at all', {}, 'fail'],
  ['guards of this machine only', {}, 'fail', ONE],
  ['guards in the project', ONE, 'pass'],
  ['the same guards in both', ONE, 'pass', ONE],
  ['more guards at home, for every project', ONE, 'pass', TWO],
  ['more guards of this project that are not shared', { ...ONE, '.claude/settings.local.json': deny('Bash(ssh *)') }, 'fail'],
  ['only the file that stays on this machine', { '.claude/settings.local.json': deny('Bash(ssh *)') }, 'fail'],
]);
test('FLEET-03: project settings that git ignores do not count', (t) => {
  const dirs = world(t, { project: { '.gitignore': '.claude\n', a: '' } });
  commitAll(dirs.root);
  mkdirSync(join(dirs.root, '.claude'));
  writeFileSync(join(dirs.root, '.claude/settings.json'), JSON.stringify(deny('Bash(ssh *)')));
  assert.equal(check('FLEET-03', dirs).status, 'fail');
});
