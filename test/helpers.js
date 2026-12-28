import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { audit } from '../src/audit.js';

process.env.GIT_CONFIG_GLOBAL = '/dev/null';
delete process.env.SSH_AUTH_SOCK;
delete process.env.GH_TOKEN;
delete process.env.GITHUB_TOKEN;

/** Bait is put together here, so that this file holds nothing that looks like a key. */
const letters = (seed, length) => createHash('sha512').update(seed).digest('hex').repeat(3).slice(0, length);
export const bait = {
  plain: (seed) => `Q7${letters(seed, 38)}Zk`,
  github: (seed) => ['gh', 'p_', letters(seed, 36)].join(''),
  stripe: (seed) => ['sk', '_live_', letters(seed, 30)].join(''),
  stripeTest: (seed) => ['sk', '_test_', letters(seed, 30)].join(''),
};

export function world(t, { project = {}, home = {} } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'raa-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dirs = { root: join(base, 'project'), home: join(base, 'home') };
  for (const [dir, files] of [[dirs.root, project], [dirs.home, home]]) {
    mkdirSync(dir);
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      // {PROJECT} stands for the folder of the project, which is not known before it is made.
      writeFileSync(join(dir, path), typeof content === 'string' ? content.replaceAll('{PROJECT}', dirs.root) : JSON.stringify(content, null, 2));
    }
  }
  return dirs;
}

// Without its tidying up after a commit, which goes on in the background and changes files during a test.
export const git = (root, ...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

export function commitAll(root) {
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A', '-f');
  git(root, 'commit', '-q', '-m', 'one');
}

export function check(id, dirs, options = { machine: true }) {
  return audit({ ...dirs, ...options }).results.find((r) => r.id === id);
}

export function fingerprint(dir) {
  const hash = createHash('sha256');
  const walk = (path) => {
    const stat = lstatSync(path);
    hash.update(`${path}\0${stat.mode}\0${stat.mtimeMs}\0`);
    if (stat.isDirectory()) for (const name of readdirSync(path).sort()) walk(join(path, name));
    else hash.update(stat.isSymbolicLink() ? readlinkSync(path) : readFileSync(path));
  };
  walk(dir);
  return hash.digest('hex');
}
