import { posix } from 'node:path';
import { parseJson } from './files.js';

const KINDS = {
  lint: /\b(?:eslint|oxlint|stylelint|ruff|flake8|pylint|golangci-lint|rubocop)\b|\bbiome\s+(?:check|lint|ci)\b|\bnext\s+lint\b|\bcargo\s+clippy\b/,
  // `next build` checks the types too, unless the project switches that off.
  types: /\b(?:tsc|vue-tsc|svelte-check|mypy|pyright)\b|\b(?:go|cargo)\s+(?:build|check|vet)\b|\bnext\s+build\b/,
  tests: /\b(?:vitest|jest|mocha|ava|pytest|rspec)\b|\bplaywright\s+test\b|\bcypress\s+run\b|\bnode\s+(?:\S+\s+)*--test\b|\b(?:go|cargo|deno|bun)\s+test\b/,
};
const DEPLOYS =
  /(?:^|\s)(?:ssh|scp|sftp)\s(?!-T\b)|\brsync\s.*\s\S+:\S|\bkubectl\s+(?:apply|set|rollout)\b|\bhelm\s+upgrade\b|\bvercel\b.*(?:--prod\b|\bdeploy\b)|\bnetlify\s+deploy\b|\bfly(?:ctl)?\s+deploy\b|\bwrangler\s+(?:deploy|publish|pages\s+deploy)\b|\b(?:firebase|serverless|sls|cdk|sam)\s+deploy\b|\baws\s+(?:s3\s+sync|ecs\s+update-service|lambda\s+update|cloudformation\s+deploy)\b|\bgcloud\s+(?:run|app)\s+deploy\b|\bterraform\s+apply\b|\b(?:npm|pnpm|yarn)\s+publish\b/;
const MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const TAKES_VALUE = new Set(['-w', '--workspace', '--filter', '-F', '-C', '--dir', '--prefix', '--cwd']);
const NOT_SCRIPTS = new Set(['run', 'run-script', 'exec', 'dlx', 'x', 'workspace', 'workspaces', 'foreach', 'install', 'i', 'ci', 'add', 'publish', 'audit']);
const OPAQUE = /^(?:make|just|task|gradle|\.\/gradlew|mvn|bazel|earthly|dagger|nx|act)\b/;
const HARMLESS = /\|\|\s*(?:true|:|exit\s+0|echo\b)/;

const empty = () => ({ kinds: new Set(), opaque: false, deploys: false });
const add = (into, more) => {
  more.kinds.forEach((kind) => into.kinds.add(kind));
  into.opaque ||= more.opaque;
  into.deploys ||= more.deploys;
  return into;
};

/** Says what a command does, looking through package scripts, shell files and a Dockerfile. */
export class Commands {
  constructor(project, files) {
    this.read = (file) => {
      try {
        return project.read(file);
      } catch {
        return null;
      }
    };
    /** Folder of each package.json: { name, scripts }. */
    this.packages = new Map();
    for (const file of files.filter((path) => posix.basename(path) === 'package.json')) {
      try {
        const manifest = parseJson(this.read(file) ?? '{}');
        const scripts = Object.entries(manifest?.scripts ?? {}).filter(([, command]) => typeof command === 'string');
        this.packages.set(posix.dirname(file), { name: manifest?.name, scripts: new Map(scripts) });
      } catch {
        // A manifest nobody can read adds no scripts.
      }
    }
  }

  explain(text, depth = 0, from = '.') {
    let dir = from;
    const found = empty();
    if (depth > 6) return found;
    for (const line of String(text).replace(/\\\r?\n\s*/g, ' ').split('\n')) {
      if (/^\s*(?:#|$)/.test(line)) continue;
      if (line.length > 20_000) {
        found.opaque = true;
        continue;
      }
      // What a line says and then ignores does not stop anything.
      const ignored = HARMLESS.test(line);
      for (const part of /\b(?:concurrently|run-[ps]|npm-run-all)\b/.test(line) ? [line] : line.split(/&&|\|\||;|\|/)) {
        const into = /^\s*cd\s+["']?([\w./-]+)["']?\s*$/.exec(part)?.[1];
        if (into) dir = posix.normalize(posix.join(dir, into)).replace(/\/$/, '');
        const one = this.#command(part.trim(), depth, dir);
        if (ignored) one.kinds.clear();
        add(found, one);
      }
    }
    return found;
  }

  /** A script of the package in `dirs`: the same name in another package is another script. */
  #script(name, depth, dirs) {
    const found = empty();
    for (const dir of dirs) {
      const scripts = this.packages.get(dir)?.scripts;
      if (!scripts?.has(name)) continue;
      for (const key of [`pre${name}`, name, `post${name}`]) if (scripts.has(key)) add(found, this.explain(scripts.get(key), depth + 1, dir));
    }
    return found;
  }

  /** The packages a call of npm, pnpm or yarn is about. */
  #targets(words, dir) {
    const nested = [...this.packages.keys()].filter((key) => key !== '.');
    const value = (flags) => words.flatMap((word, i) => (flags.includes(word) ? [words[i + 1]] : flags.some((flag) => word.startsWith(`${flag}=`)) ? [word.slice(word.indexOf('=') + 1)] : [])).filter(Boolean);
    const folder = value(['--prefix', '-C', '--dir', '--cwd'])[0];
    if (folder) return [posix.normalize(posix.join(dir, folder))];
    const chosen = value(['-w', '--workspace', '--filter', '-F']);
    if (words[1] === 'workspace' && words[2]) chosen.push(words[2]);
    if (chosen.length > 0) return nested.filter((key) => chosen.some((one) => posix.normalize(one) === key || this.packages.get(key).name === one));
    return words.some((word) => ['--workspaces', '-ws', '-r', '--recursive', 'foreach'].includes(word)) ? nested : [dir];
  }

  #command(command, depth, dir) {
    const found = empty();
    const words = command.split(/\s+/).filter((word) => !/^[A-Z_][A-Z0-9_]*=/.test(word));
    while (['cross-env', 'time', 'sudo', 'then', 'do', 'if', '!', 'npx', 'dotenv', '--'].includes(words[0])) words.shift();
    const text = words.join(' ');
    if (/^(?:concurrently|run-[ps]|npm-run-all)$/.test(words[0] ?? '')) {
      for (const [, quoted] of command.matchAll(/["']([^"']+)["']/g)) add(found, this.explain(quoted.replace(/^npm:/, 'npm run '), depth + 1, dir));
      if (words[0] !== 'concurrently') for (const word of words.slice(1)) add(found, this.#script(word, depth, [dir]));
      return found;
    }
    if (words[0] === 'turbo') {
      for (const word of words.slice(1)) add(found, this.#script(word, depth, this.packages.keys()));
      return found;
    }
    if (OPAQUE.test(text)) found.opaque = true;
    if (/^(?:echo|printf|cat|grep)$/.test(words[0] ?? '')) return found;
    for (const [kind, tool] of Object.entries(KINDS)) if (tool.test(text) && !/\binstall\b/.test(text)) found.kinds.add(kind);
    if (DEPLOYS.test(` ${text}`)) found.deploys = true;
    if (MANAGERS.has(words[0])) {
      const names = words.slice(1).filter((word, i, all) => !word.startsWith('-') && !TAKES_VALUE.has(all[i - 1]) && !NOT_SCRIPTS.has(word));
      const targets = this.#targets(words, dir);
      const name = names.find((word) => targets.some((target) => this.packages.get(target)?.scripts.has(word)));
      if (name) add(found, this.#script(name, depth, targets));
    }
    const file = /(?:^|\s)(?:\.\/)?([\w./-]+\.sh)\b/.exec(text)?.[1];
    if (file && !found.deploys) {
      const content = this.read(posix.normalize(posix.join(dir, file))) ?? this.read(posix.normalize(file));
      if (content === null) found.opaque = true;
      else add(found, this.explain(content, depth + 1, dir));
    }
    if (/^docker\s+(?:buildx\s+)?build\b/.test(text)) add(found, this.image(depth));
    return found;
  }

  /** What the image build itself checks. */
  image(depth = 0) {
    const steps = (this.read('Dockerfile') ?? '').replace(/\\\r?\n\s*/g, ' ').split('\n').flatMap((line) => /^\s*RUN\s+(.*)$/i.exec(line)?.[1] ?? []);
    const found = this.explain(steps.join('\n'), depth + 1);
    found.deploys = false;
    return found;
  }
}
