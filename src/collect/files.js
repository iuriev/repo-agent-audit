import { closeSync, lstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const MAX_BYTES = 2_000_000;
const MAX_LARGE_BYTES = 200_000_000;
const MAX_FILES = 60_000;
const SKIPPED_DIRS = new Set(['.git', 'node_modules', 'bower_components', '.venv', 'venv', '__pycache__', '.next', '.nuxt', '.turbo', '.cache', '.pnpm-store', 'coverage']);

/** A project is somebody else's text: links are not followed, and only plain files of a sane size are read. */
export class Project {
  constructor(root) {
    this.root = realpathSync(root);
    if (!statSync(this.root).isDirectory()) throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' });
  }

  walk() {
    this.walked ??= this.#walk();
    return this.walked;
  }

  #walk() {
    const files = [];
    const repositories = [];
    const notes = { tooLarge: 0, unreadable: 0, truncated: false, left: [] };
    const queue = [this.root];
    while (queue.length > 0) {
      const dir = queue.pop();
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        notes.unreadable += 1;
        continue;
      }
      for (const entry of entries) {
        const path = join(dir, entry.name);
        if (entry.name === '.git' && dir !== this.root) repositories.push(relative(this.root, dir).split(sep).join('/'));
        if (entry.isDirectory()) {
          if (!SKIPPED_DIRS.has(entry.name)) queue.push(path);
        } else if (entry.isFile()) {
          if (files.length >= MAX_FILES) return { files, repositories: repositories.sort(), notes: { ...notes, truncated: true } };
          files.push(relative(this.root, path).split(sep).join('/'));
        }
      }
    }
    return { files: files.sort(), repositories: repositories.sort(), notes };
  }

  /** The text, or null when there is no such plain file inside the project. Throws 'TOO_LARGE'. */
  read(path, maxBytes = MAX_BYTES) {
    const full = join(this.root, path);
    let real;
    try {
      if (!lstatSync(full).isFile()) return null;
      real = realpathSync(full);
    } catch {
      return null;
    }
    if (!real.startsWith(this.root + sep)) return null;
    if (statSync(real).size > maxBytes) throw Object.assign(new Error('too large'), { code: 'TOO_LARGE' });
    const bytes = readFileSync(real);
    return bytes.subarray(0, 8000).includes(0) ? null : bytes.toString('utf8');
  }
}

/** Text files too large to hold at once. `visit` gets pieces that overlap, so that no key is cut in two. */
export function readLargeText(path, visit) {
  if (statSync(path).size > MAX_LARGE_BYTES) return false;
  let text = true;
  let first = true;
  readBigFile(path, (piece, limit) => {
    if (first) text = !piece.slice(0, 8000).includes('\0');
    first = false;
    if (text) visit(piece, limit);
  });
  return true;
}

/** A file of the owner's own, where links are normal. */
export function readOwn(path) {
  try {
    const stat = statSync(path);
    return stat.isFile() && stat.size <= 20_000_000 ? readFileSync(path, 'utf8') : null;
  } catch {
    return null;
  }
}

export function readBigFile(path, visit) {
  const CHUNK = 8_000_000;
  const OVERLAP = 8_000;
  const file = openSync(path, 'r');
  try {
    const buffer = Buffer.allocUnsafe(CHUNK);
    for (let position = 0; ; position += CHUNK - OVERLAP) {
      const length = readSync(file, buffer, 0, CHUNK, position);
      const last = length < CHUNK;
      visit(buffer.latin1Slice(0, length), last ? length : CHUNK - OVERLAP);
      if (last) return;
    }
  } finally {
    closeSync(file);
  }
}

/** JSON.parse quotes the text it fails on, so its message must not travel further. */
export function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('not valid JSON'), { code: 'BAD_JSON' });
  }
}
