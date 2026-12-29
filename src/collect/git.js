import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { findFilledKeys, secretKind } from './secrets.js';

const MAX_BLOBS = 400;
// `.dev.vars` is the local env file of Cloudflare's wrangler.
export const isEnvFile = (path) => /(?:^|\/)(?:\.(?:env|dev\.vars)(?:\.[^/]+)?|[^/]+\.env)$/.test(path);

// A repository can name programs for git to run (a file monitor, a signature checker, a pager), so
// every such setting is overridden, and nothing is fetched.
export function git(root, args) {
  const result = spawnSync(
    'git',
    ['--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'log.showSignature=false', '-c', 'protocol.allow=never', ...args],
    {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 200_000_000,
      timeout: 60_000,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_EXTERNAL_DIFF: '' },
    },
  );
  if (result.error || result.status !== 0) throw Object.assign(new Error('git failed'), { code: 'GIT_FAILED' });
  return result.stdout;
}

/** Commits that git has already fetched and this folder does not hold yet. What they mend would still be shown as broken. */
export function commitsBehind(root) {
  try {
    return Number(git(root, ['rev-list', '--count', 'HEAD..@{upstream}']).trim());
  } catch {
    return 0;
  }
}

export function hasRemote(root) {
  try {
    return git(root, ['remote']).trim() !== '';
  } catch {
    return false;
  }
}

function insideRepository(dir) {
  return existsSync(join(dir, '.git')) || (dirname(dir) !== dir && insideRepository(dirname(dir)));
}

/** Sign-ins written into the repository's own settings: an address with a token, a header. */
function configKeys(root) {
  return git(root, ['config', '--local', '--no-includes', '--list', '-z']).split('\0').flatMap((entry) => {
    const [key, value = ''] = entry.split(/\n([\s\S]*)/);
    const name = key.split('.').at(-1);
    const header = /^\s*authorization:\s*(.*)$/i.exec(value);
    const found = header ? secretKind(header[1], 'authorization') : secretKind(value) ?? (/^https?:/.test(key.split('.').slice(1).join('.')) ? secretKind(key) : null);
    return found ? [{ file: '.git/config', name: `${name}: ${found}` }] : [];
  });
}

/** Files that belong to the project: tracked, or new and not ignored. Null outside a repository. */
export function ownFiles(root) {
  if (!insideRepository(root)) return null;
  return new Set(git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0'));
}

/** The folders of all working trees, the main one first. A folder counts only when it points back here. */
export function worktrees(root) {
  if (!insideRepository(root)) return [];
  const common = realpathSync(resolve(root, git(root, ['rev-parse', '--git-common-dir']).trim()));
  const paths = git(root, ['worktree', 'list', '--porcelain', '-z']).split('\0').filter((line) => line.startsWith('worktree ')).map((line) => line.slice(9));
  return paths.filter((path, i) => {
    try {
      return i === 0 || readFileSync(join(path, '.git'), 'utf8').startsWith(`gitdir: ${common}/worktrees/`);
    } catch {
      return false;
    }
  });
}

/**
 * Of these files, those that only this machine has: git ignores them now and never held them, on any branch.
 * A key there cannot leave through git. Outside a repository nothing is ignored, so the set is empty.
 */
export function localOnly(root, files) {
  if (files.length === 0 || !insideRepository(root)) return new Set();
  const names = new Set(git(root, ['ls-files', '-z', '--full-name', '--others', '--ignored', '--exclude-standard', '--', ...files.map((file) => `:(top,literal)${file}`)]).split('\0').filter(Boolean));
  return new Set(files.filter((file) => names.has(file) && git(root, ['log', '--all', '--format=%H', '-1', '--', `:(top,literal)${file}`]).trim() === ''));
}

export function collectGit(root) {
  if (!insideRepository(root)) return { repository: false, configKeys: [] };
  // A repository that git refuses to open is not the same as no repository: this one throws.
  git(root, ['rev-parse', '--git-dir']);
  const tracked = new Set(git(root, ['ls-files', '-z', '--full-name']).split('\0').filter(isEnvFile));
  const shallow = git(root, ['rev-parse', '--is-shallow-repository']).trim() === 'true';
  const blobs = new Map();
  let hasCommits = true;
  try {
    git(root, ['rev-parse', '--verify', '-q', 'HEAD']);
  } catch {
    hasCommits = false;
  }
  if (hasCommits) {
    const log = git(root, ['log', '--all', '--format=', '--raw', '--no-abbrev', '--no-renames', '--no-ext-diff', '-m', '-z', '--', ':(top,glob)**/.env*', ':(top,glob)**/*.env', ':(top,glob)**/.dev.vars*']).split('\0');
    for (let i = 0; i + 1 < log.length; i += 2) {
      const hash = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) [AM]/.exec(log[i].trim())?.[1];
      if (hash && isEnvFile(log[i + 1])) blobs.set(hash, log[i + 1]);
    }
  }
  const history = new Map();
  for (const [hash, path] of [...blobs].slice(0, MAX_BLOBS)) {
    for (const { name } of findFilledKeys(git(root, ['cat-file', 'blob', hash]))) {
      history.set(`${path}\0${name}`, { file: path, name, stillTracked: tracked.has(path) });
    }
  }
  return { repository: true, configKeys: configKeys(root), shallow, incomplete: blobs.size > MAX_BLOBS, keys: [...history.values()] };
}
