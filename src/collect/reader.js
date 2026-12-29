import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { printable } from '../printable.js';
import { Project } from './files.js';
import { isEnvFile } from './git.js';
import { ownOfAll } from './repositories.js';
import { findTokens, mayHoldKey, withoutRandom } from './secrets.js';

const EXAMPLE = /\.(?:example|sample|template|dist)$/;
const HOLDS_KEYS = /(?:^|\/)(?:\.npmrc|\.netrc|\.git-credentials|\.pypirc|id_[a-z0-9_]+|settings\.local\.json|(?:credentials?|secrets?)(?:\.[\w-]+)*)$|\.(?:pem|key|p12|pfx|jks|keystore|kdbx|tfstate|tfvars|plist)$/i;
const MAX_LINE = 400;
const HIDDEN = '(this line is hidden: it may hold a key)';
const digest = (lines) => createHash('sha256').update(lines.map((line) => line.trim()).join('\n')).digest('hex').slice(0, 16);

const readable = (file) => EXAMPLE.test(file) || (!isEnvFile(file) && !HOLDS_KEYS.test(file));
/** Files of a plugin are named `plugin:<name>/<path>`. They are other people's text as much as the project is. */
const PLUGIN = 'plugin:';

/** The project as an agent may see it: its own text files, without those that hold keys, and without such lines. */
export class Reader {
  #plugins;

  /** `findPlugins` gives { name, path } of plugins; it is asked only when somebody names one. */
  constructor(project, findPlugins = () => []) {
    this.project = project;
    this.findPlugins = findPlugins;
    const own = ownOfAll(project);
    this.files = project.walk().files.filter((file) => (!own || own.has(file)) && readable(file));
  }

  #plugin(file) {
    this.#plugins ??= this.findPlugins().flatMap(({ name, path }) => {
      try {
        const folder = new Project(path);
        return [{ start: `${PLUGIN}${name}/`, folder, files: folder.walk().files.filter(readable) }];
      } catch {
        return [];
      }
    });
    return this.#plugins.find(({ start }) => file.startsWith(start));
  }

  /** Files whose name contains the part. Those of plugins only when the part asks for them. */
  #named(part) {
    const low = part.toLowerCase();
    if (!low.startsWith(PLUGIN)) return this.files.filter((file) => file.toLowerCase().includes(low));
    this.#plugin(part);
    return this.#plugins.flatMap(({ start, files }) => files.map((file) => start + file)).filter((file) => file.toLowerCase().startsWith(low));
  }

  #lines(file) {
    const plugin = file.startsWith(PLUGIN) ? this.#plugin(file) : null;
    const [folder, files, name] = plugin ? [plugin.folder, plugin.files, file.slice(plugin.start.length)] : [this.project, this.files, file];
    if (!files.includes(name)) return null;
    let text;
    try {
      text = folder.read(name);
    } catch {
      return null;
    }
    // A private key is spread over many lines, and only the first one tells what it is.
    if (text === null || findTokens(text).some((hit) => hit.name === 'a private key')) return null;
    return text.split(/\r?\n/);
  }

  #show(line) {
    return mayHoldKey(line) ? HIDDEN : printable(withoutRandom(line)).slice(0, MAX_LINE);
  }

  list(part = '') {
    const found = this.#named(part);
    return { files: found.slice(0, 300).map((file) => printable(withoutRandom(file))), more: Math.max(0, found.length - 300) };
  }

  /** Plain words, no patterns: a pattern could be made to run for ever. */
  search(words, part = '') {
    const wanted = words.map((word) => word.toLowerCase()).filter((word) => word.length > 1);
    const hits = [];
    if (wanted.length === 0) return { hits, more: false };
    for (const file of this.#named(part)) {
      for (const [i, line] of (this.#lines(file) ?? []).entries()) {
        const low = line.toLowerCase();
        if (!wanted.some((word) => low.includes(word))) continue;
        if (hits.length === 100) return { hits, more: true };
        hits.push(`${printable(withoutRandom(file))}:${i + 1}  ${this.#show(line.trim())}`);
      }
    }
    return { hits, more: false };
  }

  read(file, from = 1, count = 250) {
    const lines = this.#lines(posix.normalize(file));
    if (!lines) return null;
    const start = Math.max(1, Math.trunc(from));
    return { lines: lines.slice(start - 1, start - 1 + Math.min(250, count)).map((line, i) => `${start + i}  ${this.#show(line)}`), total: lines.length };
  }

  /** What a citation is about: the line and its neighbours. Null when there is nothing to cite. */
  cite(file, line) {
    const lines = this.#lines(file);
    const content = lines?.[line - 1];
    if (!content?.trim() || mayHoldKey(content)) return null;
    return { file, line, hash: digest(lines.slice(Math.max(0, line - 2), line + 1)) };
  }

  /** The line as an agent may see it: one that may hold a key stays hidden. */
  quote(file, line) {
    return this.#show((this.#lines(file)?.[line - 1] ?? '').trim());
  }

  /** Where the cited lines are now, or null when they changed. */
  find({ file, line, hash }) {
    const lines = this.#lines(file);
    if (!lines) return null;
    const here = (n) => digest(lines.slice(Math.max(0, n - 2), n + 1)) === hash;
    if (here(line)) return line;
    const other = lines.findIndex((_, i) => here(i + 1));
    return other === -1 ? null : other + 1;
  }
}
