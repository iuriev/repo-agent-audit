import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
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

test('DEL-03 says where a tested restore is written down, and does not take it for proof', (t) => {
  const at = (text) => check('DEL-03', world(t, { project: { 'BACKUP.md': text } }));
  const told = at('# Copies\n\nWe restored the newest one\nand compared the rows.\n');
  assert.deepEqual([told.status, told.detail], ['not checked', ['BACKUP.md:3  speaks of a restore that was tested: look there first']]);
  assert.deepEqual(at('Verified with `pg_restore --list`.\nTo restore, run this.\n').detail, []);
});
