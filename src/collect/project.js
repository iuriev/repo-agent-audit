import { createHash } from 'node:crypto';
import { join, posix } from 'node:path';
import { SKIPS_QUESTIONS } from './claude.js';
import { parseJson, readLargeText } from './files.js';
import { isEnvFile } from './git.js';
import { findDefinedKeys, findFilledKeys, findTokens } from './secrets.js';

const LOCKFILES = { 'package-lock.json': 'npm', 'npm-shrinkwrap.json': 'npm', 'pnpm-lock.yaml': 'pnpm', 'yarn.lock': 'yarn', 'bun.lock': 'bun', 'bun.lockb': 'bun' };
// Settings files of PHP programs keep their passwords in define() lines.
const PHP_SETTINGS = /(?:^|\/)(?:wp-config|config|configuration|settings|local[-_]?settings)(?:[-.][\w.-]+)?\.php$/i;
/** A copy of somebody else's program: a key in it may be its author's, shipped to everybody. */
export const COPIED_PROGRAM = /(?:^|\/)(?:wp-content\/(?:plugins|themes|mu-plugins)|wp-includes|wp-admin|vendor|third[_-]?party|bower_components)\//;
const RUNS_COMMANDS = /(?:\.sh|(?:^|\/)package\.json|(?:^|\/)[Mm]akefile|(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml)$/;

function installs(project, lockfile) {
  const manager = LOCKFILES[posix.basename(lockfile)];
  const dir = posix.dirname(lockfile);
  const read = (name) => project.read(posix.join(dir, name)) ?? '';
  const manifest = parseJson(read('package.json') || '{}') ?? {};
  const pinned = /^(\w+)@(\d+)/.exec(manifest.packageManager ?? '');
  const major = pinned?.[1] === manager ? Number(pinned[2]) : null;
  const npmrc = read('.npmrc');
  if (/^\s*ignore-scripts\s*=\s*true/m.test(npmrc)) return { lockfile, status: 'blocked' };
  if (manager === 'bun') return { lockfile, status: 'blocked' };
  if (manager === 'pnpm') {
    if (/dangerously-?allow-?all-?builds['"]?\s*[:=]\s*true/i.test(npmrc + read('pnpm-workspace.yaml') + read('package.json'))) return { lockfile, status: 'open', packages: ['every package'] };
    return { lockfile, status: major !== null && major >= 10 ? 'blocked' : 'unknown' };
  }
  if (manager === 'yarn') return { lockfile, status: /^\s*enableScripts:\s*false/m.test(read('.yarnrc.yml')) ? 'blocked' : 'unknown' };
  let text;
  try {
    text = project.read(lockfile, 50_000_000);
  } catch {
    return { lockfile, status: 'unknown' };
  }
  const packages = Object.entries(parseJson(text)?.packages ?? {}).filter(([, entry]) => entry?.hasInstallScript).map(([path]) => path.split('node_modules/').at(-1)).filter(Boolean);
  const reviewed = Object.keys(manifest.allowScripts ?? {}).map((name) => name.replace(/(.)@.*$/, '$1'));
  const open = [...new Set(packages)].filter((name) => !reviewed.includes(name));
  const allowAll = /^\s*dangerously-allow-all-scripts\s*=\s*true/m.test(npmrc);
  // npm 12 blocks what nobody reviewed; npm 11 only warns about it.
  return open.length === 0 || (major !== null && major >= 12 && !allowAll) ? { lockfile, status: 'blocked' } : { lockfile, status: 'open', packages: open };
}

export function collectProject(project) {
  const { files, notes } = project.walk();
  const keys = [];
  const bypass = [];
  const lockfiles = [];
  const skills = new Set();
  const programs = createHash('sha256');
  for (const file of files) {
    const skill = /^\.claude\/skills\/([^/]+)\/.*\.(?:sh|py|js|mjs|cjs|ts|rb)$/.exec(file);
    if (skill) {
      skills.add(skill[1]);
      try {
        programs.update(`${file}\0${project.read(file) ?? ''}\0`);
      } catch {
        programs.update(`${file}\0`);
      }
    }
    if (LOCKFILES[posix.basename(file)]) {
      lockfiles.push(file);
      continue;
    }
    let text;
    try {
      text = project.read(file);
    } catch (error) {
      try {
        if (error.code !== 'TOO_LARGE') throw error;
        const names = new Set();
        const read = readLargeText(join(project.root, file), (piece) => findTokens(piece).forEach((hit) => names.add(hit.name)));
        if (!read) {
          notes.tooLarge += 1;
          notes.left.push(file);
        }
        for (const name of names) keys.push({ file, name });
      } catch {
        notes.unreadable += 1;
      }
      continue;
    }
    if (text === null) continue;
    const hits = new Map();
    for (const hit of findTokens(text)) hits.set(hit.line, hit);
    if (isEnvFile(file)) for (const hit of findFilledKeys(text)) hits.set(hit.line, hit);
    if (PHP_SETTINGS.test(file) && !/[-.](?:sample|example|dist|default)\./i.test(posix.basename(file))) for (const hit of findDefinedKeys(text)) hits.set(hit.line, hit);
    for (const hit of [...hits.values()].sort((a, b) => a.line - b.line)) keys.push({ file, ...hit });
    if (RUNS_COMMANDS.test(file) && !file.startsWith('.devcontainer/')) {
      text.split('\n').forEach((line, i) => {
        if (!/^\s*(?:#|\/\/)/.test(line) && SKIPS_QUESTIONS.test(line)) bypass.push({ file, line: i + 1 });
      });
    }
  }
  return {
    keys,
    bypass,
    skills: [...skills],
    skillsState: skills.size > 0 ? programs.digest('hex') : '',
    notes,
    installs: lockfiles.map((lockfile) => {
      try {
        return installs(project, lockfile);
      } catch {
        return { lockfile, status: 'unknown' };
      }
    }),
  };
}
