import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { audit } from '../src/audit.js';
import { check, commitAll, git, world } from './helpers.js';

const ghSays = (role) => `#!/bin/sh
if [ "$*" = "auth status" ]; then
  echo "  ✓ Logged in to github.com account other (keyring)"
  echo "  - Token scopes: 'repo'"
elif [ "$*" = "api --hostname github.com --method GET repos/acme/shop/collaborators/other/permission" ]; then
  echo '{"permission":"${role}"}'
else
  exit 1
fi
`;

test('SEC-04: a login with wide scopes counts only where it can write', (t) => {
  const at = (role) => {
    const dirs = world(t, { project: { 'a.js': '1\n' }, home: { 'bin/gh': ghSays(role) } });
    commitAll(dirs.root);
    git(dirs.root, 'remote', 'add', 'origin', 'git@github.com:acme/shop.git');
    chmodSync(join(dirs.home, 'bin/gh'), 0o755);
    const before = process.env.PATH;
    process.env.PATH = `${dirs.home}/bin:${before}`;
    try {
      return audit({ ...dirs, machine: true, github: true }).results.find((r) => r.id === 'SEC-04');
    } finally {
      process.env.PATH = before;
    }
  };
  assert.deepEqual([at('none').status, at('none').detail], ['pass', ['gh, account other  cannot write to acme/shop, but it can to its other repositories']]);
  assert.equal(at('read').status, 'pass');
  assert.deepEqual([at('write').status, at('write').found], ['fail', ['gh, account other  repo; its role in acme/shop: write']]);
  assert.deepEqual([at('nonsense').status, at('nonsense').question.options.map((o) => o.id)], ['not checked', ['reads', 'writes']]);
});

// Two sign-ins with tokens that name no rights. The token of each decides what GitHub says to a commit made of nothing.
const ghTries = (replies) => `#!/bin/sh
case "$*" in
  "auth status")
    echo "  ✓ Logged in to github.com account owner (keyring)"; echo "  - Active account: true"
    echo "  ✓ Logged in to github.com account other (keyring)"; echo "  - Active account: false";;
  "auth token --hostname github.com --user owner") echo "t-owner";;
  "auth token --hostname github.com --user other") echo "t-other";;
  "api --hostname github.com --method GET repos/acme/shop") echo '{"default_branch":"main"}';;
  "api --hostname github.com --method POST repos/acme/shop/git/commits --input -")
    echo "$GH_TOKEN" >> "$HOME_OF_TEST/asked"
    case "$GH_TOKEN" in
${Object.entries(replies).map(([token, body]) => `      ${token}) echo '${body}'; exit 1;;`).join('\n')}
      *) echo '{"message":"Not Found","status":"404"}'; exit 1;;
    esac;;
  *) echo '{"message":"Not Found","status":"404"}'; exit 1;;
esac
`;
const REFUSED = '{"message":"Resource not accessible by personal access token","status":"403"}';
const EMPTY = '{"message":"Invalid request.","status":"422"}';

test('SEC-04: --try-write learns what a token that names no rights may do, and only then is GitHub asked to write', (t) => {
  const at = (replies, tryWrite = true, environment = {}) => {
    const dirs = world(t, { project: { 'a.js': '1\n' }, home: { 'bin/gh': ghTries(replies) } });
    commitAll(dirs.root);
    git(dirs.root, 'remote', 'add', 'origin', 'git@github.com:acme/shop.git');
    chmodSync(join(dirs.home, 'bin/gh'), 0o755);
    const before = { ...process.env };
    Object.assign(process.env, { PATH: `${dirs.home}/bin:${before.PATH}`, HOME_OF_TEST: dirs.home, ...environment });
    try {
      const result = audit({ ...dirs, machine: true, github: true, tryWrite }).results.find((r) => r.id === 'SEC-04');
      return { ...result, asked: existsSync(join(dirs.home, 'asked')) };
    } finally {
      for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name];
      Object.assign(process.env, before);
    }
  };
  const untried = at({ 't-owner': REFUSED, 't-other': REFUSED }, false);
  assert.deepEqual([untried.status, untried.found, untried.asked], ['not checked', ['gh, account owner', 'gh, account other'], false]);
  const closed = at({ 't-owner': REFUSED, 't-other': REFUSED });
  assert.deepEqual([closed.status, closed.detail], ['pass', ['gh, account owner  its token cannot write to acme/shop: GitHub was asked to write nothing with it, and refused', 'gh, account other  its token cannot write to acme/shop: GitHub was asked to write nothing with it, and refused']]);
  const open = at({ 't-owner': REFUSED, 't-other': EMPTY });
  assert.deepEqual([open.status, open.found], ['fail', ['gh, account other  its token can write to acme/shop: GitHub was asked to write nothing with it, and was not refused']]);
  // Another sign-in is shown the repository, so "not found" means that this token is not.
  assert.equal(at({ 't-owner': REFUSED }).status, 'pass');
  // A limit, a broken answer: nothing is known, and the question stays.
  const unclear = at({ 't-owner': REFUSED, 't-other': '{"message":"API rate limit exceeded","status":"403"}' });
  assert.deepEqual([unclear.status, unclear.found], ['not checked', ['gh, account other']]);
  const named = at({ 't-owner': REFUSED, 't-other': REFUSED, 't-env': EMPTY }, true, { GH_TOKEN: 't-env' });
  assert.deepEqual([named.status, named.found], ['fail', ['GH_TOKEN  can write to acme/shop: GitHub was asked to write nothing with it, and was not refused']]);
});

test('DEL-03 says where a tested restore is written down, and does not take it for proof', (t) => {
  const at = (text) => check('DEL-03', world(t, { project: { 'BACKUP.md': text } }));
  const told = at('# Copies\n\nWe restored the newest one\nand compared the rows.\n');
  assert.deepEqual([told.status, told.detail], ['yours to check', ['BACKUP.md:3  speaks of a restore that was tested: look there first']]);
  const trial = at('# Restore from a backup\n\n```bash\n# test\npg_restore -d app --clean x\n```\n\n## Test the restore\n\nThe restore below was tested.\n\n```bash\npg_restore -d rtest x\n```\n');
  assert.deepEqual(trial.detail, ['BACKUP.md:8  has the commands that try a restore']);
  assert.match(trial.step, /^Follow the commands at BACKUP\.md:8: /);
  assert.deepEqual(at('Verified with `pg_restore --list`.\nTo restore, run this.\n').detail, []);
});

test('without the gh program the report says so, and does not ask which account is signed in', (t) => {
  const dirs = world(t, { project: { 'lefthook.yml': 'pre-commit:\n  commands:\n    lint:\n      run: npm run lint\n', '.github/workflows/check.yml': 'on: [push]\njobs:\n  check:\n    steps:\n      - run: npm test\n' } });
  commitAll(dirs.root);
  git(dirs.root, 'remote', 'add', 'origin', 'git@github.com:acme/shop.git');
  const before = process.env.PATH;
  // Only git is left to find.
  const bin = join(dirs.home, 'bin');
  mkdirSync(bin);
  symlinkSync(execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), join(bin, 'git'));
  process.env.PATH = bin;
  try {
    const { results } = audit({ ...dirs, machine: true, github: true, tryWrite: true });
    assert.deepEqual([results.find((r) => r.id === 'SEC-04').status, results.find((r) => r.id === 'SEC-04').note], ['pass', 'the gh program is not installed']);
    assert.match(results.find((r) => r.id === 'PIPE-05').note, /The gh program is not installed, so GitHub could not be asked\./);
  } finally {
    process.env.PATH = before;
  }
});
