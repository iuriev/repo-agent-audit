// A folder may hold other repositories, which its own git knows nothing about: each has its history, workflows and deploy.
import { lstatSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { git, ownFiles } from './git.js';

// Somebody else's program or a trial copy: to judge it as the project's own would be wrong. It is named, not read.
const FOREIGN = /(?:^|\/)(?:vendor|third[_-]?party|external|references?|examples?|sandbox(?:es)?|te?mp|\.[^/]+)(?:\/|$)/i;
const MANY = 60;

const originOf = (root) => {
  try {
    return git(root, ['config', '--local', '--no-includes', '--get', 'remote.origin.url']).trim().replace(/\.git$/, '') || null;
  } catch {
    return null;
  }
};

/** A second working tree has a .git file that leads to the first one: it is the same repository. */
function isWorkingTree(root) {
  const path = join(root, '.git');
  try {
    return lstatSync(path).isFile() && /^gitdir:.*[\\/]worktrees[\\/]/.test(readFileSync(path, 'utf8'));
  } catch {
    return true;
  }
}

const known = new WeakMap();

/** `names` are read with the project. `skipped` lie here too and are not: foreign programs, copies, too many. */
export function repositoriesIn(project) {
  if (!known.has(project)) {
    const names = [];
    const skipped = [];
    const origins = new Set([originOf(project.root)]);
    for (const name of project.walk().repositories) {
      const root = join(project.root, name);
      if (isWorkingTree(root)) continue;
      const origin = originOf(root);
      if (FOREIGN.test(name) || (origin && origins.has(origin)) || names.length >= MANY) skipped.push(name);
      else names.push(name);
      origins.add(origin);
    }
    known.set(project, { names, skipped });
  }
  return known.get(project);
}

/** The repository inside the project that a file belongs to, or '' for the project itself. The deepest one counts. */
export function repositoryOfFile(project, file) {
  const { names, skipped } = repositoriesIn(project);
  return [...names, ...skipped].filter((name) => file.startsWith(`${name}/`)).sort((a, b) => b.length - a.length)[0] ?? '';
}

/** Files of the project's own repository, without those inside. Null when nothing has to be left out. */
export function ownOf(project) {
  const own = ownFiles(project.root);
  const { names, skipped } = repositoriesIn(project);
  if (names.length + skipped.length === 0) return own;
  return new Set((own ? [...own] : project.walk().files).filter((file) => repositoryOfFile(project, file) === ''));
}

/** The same with the files of every repository inside that is read. */
export function ownOfAll(project) {
  const own = ownOf(project);
  for (const name of repositoriesIn(project).names) for (const file of ownFiles(join(project.root, name)) ?? []) if (file && repositoryOfFile(project, posix.join(name, file)) === name) own.add(posix.join(name, file));
  return own;
}
