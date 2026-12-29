import { lstatSync, readFileSync } from 'node:fs';
import { basename, join, posix } from 'node:path';
import { parseJson } from './files.js';
import { isEnvFile, worktrees } from './git.js';
import { ownOf, repositoryOfFile } from './repositories.js';
import { sameValues } from './secrets.js';

const TEST = /(?:^|\/)(?:tests?|__tests__|e2e|fixtures)\/|\.(?:test|spec)\.\w+$/;
const CODE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|rb)$/;
const SHELL = /\.(?:sh|bash|zsh)$|(?:^|\/)[Mm]akefile$|(?:^|\/)[Jj]ustfile$/;
const COMPOSE = /(?:^|\/)(?:docker-)?compose[^/]*\.ya?ml$/;
const PRODUCTION = /(?:^|\/)(?:deploy|deployment|infra)\/|(?:^|[/._-])prod(?:uction)?(?=[/._-])/i;
const COMMENT = /^\s*(?:#|\/\/|\*|\/\*)/;

const BY_NAME = /(?:^|[\s;&|('"`])(?:pkill|killall|taskkill\s+.*\/im)\b/i;
const BY_PORT = /\blsof\b.*\|.*\bkill\b|\bkill\b[^|;]*(?:\$\(|`)\s*(?:lsof|fuser)\b|\bfuser\s+(?:-\w+\s+)*-\w*k|\bkill-port\b/;
const EVERY_CONTAINER = /\bdocker\s+(?:container\s+)?(?:stop|kill|rm)\b[^|;]*(?:\$\(|`)\s*docker\s+(?:container\s+)?(?:ps|ls)\b/;
const OWN = /\bpkill\b[^;&|]*(?:\s-P\b|\$\{?(?:PWD|ROOT|PROJECT_DIR|REPO_ROOT)\b)/;
// A name looked up inside a container matches only the processes of that container, written as a command or as
// arguments: `docker exec app pkill node`, spawn('docker', ['exec', name, 'pkill', '-f', MARKER]).
const IN_CONTAINER = /\b(?:docker(?:['",\s]+compose)?|podman|kubectl)['",\s[]+exec\b[^;&|]*\b(?:pkill|killall)\b/;
const RUNS = /\b(?:exec|spawn|execa|system|run|popen|call|check_call|check_output)\w*\s*\(|\$`/i;

/** What a command would stop without asking whose it is, or null. */
export function strangersStopped(line) {
  if (COMMENT.test(line) || OWN.test(line)) return null;
  if (EVERY_CONTAINER.test(line)) return 'stops every container';
  if (BY_PORT.test(line)) return 'stops whatever holds a port';
  return BY_NAME.test(line) && !IN_CONTAINER.test(line) ? 'stops processes by name' : null;
}

const scriptsOf = (manifest) => Object.entries(manifest?.scripts ?? {}).filter(([, command]) => typeof command === 'string');
const DEV = /^(?:dev|develop|serve|start:dev|dev[:-].+)$/;
const LITERAL_PORT = /(?:^|\s)(?:-p|--port)[=\s]+\d+/;
const VARIABLE_PORT = /(?:^|\s)(?:-p|--port)[=\s]+["']?\$/;

/** { status: 'fixed' | 'moves' | 'fine' | 'unknown' }, or null when the script starts no server itself. */
function devServer(command, dir, files, read) {
  if (/\bnext\s+dev\b/.test(command)) {
    if (LITERAL_PORT.test(command) || /\bPORT=\d/.test(command)) return 'fixed';
    // Next.js looks for a free port only when neither --port nor PORT was given (next-dev.ts, 2026-12-24).
    return VARIABLE_PORT.test(command) ? 'fine' : 'moves';
  }
  if (/(?:^|[\s/;&|])vite(?:\s+(?:dev|serve))?(?=$|\s+-|\s*[;&|])/.test(command)) {
    const config = files.find((file) => posix.dirname(file) === dir && /^vite\.config\.\w+$/.test(posix.basename(file)));
    const text = config ? read(config) ?? '' : '';
    // Without strictPort Vite takes the next free port (docs/config/server-options.md, 2026-12-24).
    if (!/strictPort['"]?\s*:\s*true/.test(text) && !/--strictPort\b/.test(command)) return 'moves';
    return LITERAL_PORT.test(command) || !/\bport['"]?\s*:/.test(text) || /\bport['"]?\s*:\s*\d+/.test(text) ? 'fixed' : 'fine';
  }
  const entry = /(?:^|\s)(?:node|tsx|ts-node|nodemon|bun)\b.*?\s(\S+\.(?:ts|js|mts|mjs|cjs))(?=\s|$)(?!.*\s\S+\.(?:ts|js|mts|mjs|cjs)(?:\s|$))/.exec(command)?.[1];
  if (entry) {
    const text = read(posix.join(dir, entry)) ?? '';
    if (/\bPORT\b/.test(text) && /env\b/.test(text)) return 'fine';
    return /\blisten\(\s*\d{2,5}\b|\bport\s*[:=]\s*\d{2,5}\b/i.test(text) ? 'fixed' : 'unknown';
  }
  return /\b(?:npm|pnpm|yarn|bun|turbo|nx|lerna)\b/.test(command) && !/\b(?:astro|nuxt|webpack|react-scripts|ng|remix|storybook)\b/.test(command) ? null : 'unknown';
}

const JOB_LIBRARY = /(?:from\s+|require\(\s*|import\s+)['"](?:node-cron|cron|croner|node-schedule|bullmq|bull|agenda|bree|toad-scheduler|pg-boss|graphile-worker|@nestjs\/schedule)['"]|\bautoRun\s*:|\bfrom\s+(?:apscheduler|celery)\b/;
const JOB_WORD = /job|cron|schedul|worker|auto_?run|background/i;
const SWITCHED_OFF_BY_HAND = /env(?:\.\w+|\[[^\]]+\])\s*(?:\?\?[^)]*\))?\s*!==?\s*['"](?:false|0|off|no)['"]|!\s*process\.env\.(?:DISABLE|NO|SKIP)_\w+/;
const SWITCHED_ON_BY_HAND = /env(?:\.\w+|\[[^\]]+\])\s*===?\s*['"](?:true|1|on|yes)['"]/;

/** 'off by hand' when a job runs until somebody switches it off, 'on by hand' for the reverse. */
function jobSwitches(file, text) {
  const lines = text.split('\n');
  return lines.flatMap((line, i) => {
    if (COMMENT.test(line)) return [];
    const kind = SWITCHED_OFF_BY_HAND.test(line) ? 'off by hand' : SWITCHED_ON_BY_HAND.test(line) ? 'on by hand' : null;
    return kind && JOB_WORD.test(lines.slice(Math.max(0, i - 2), i + 1).join('\n')) ? [{ file, line: i + 1, kind, name: /env(?:\.|\[['"]?)(\w+)/.exec(line)?.[1] }] : [];
  });
}

const DATABASE_IMAGE = /^\s*image:\s*['"]?\S*(postgres|postgis|mysql|mariadb|mongo)/im;
const DATABASE_NAME = /^(?:[A-Z_]*DATABASE_URL|[A-Z_]*(?:POSTGRES|MYSQL|MONGO)\w*(?:URL|URI|DB|DATABASE)|DB_NAME|DATABASE_NAME|PGDATABASE)$/;
const DATABASE_LINE = /^\s*(?:export\s+)?([A-Z_]*DATABASE_URL|[A-Z_]*(?:POSTGRES|MYSQL|MONGO)\w*(?:URL|URI|DB|DATABASE)|DB_NAME|DATABASE_NAME|PGDATABASE)\s*=\s*(?!["']?(?:file:|sqlite:))/m;

const SHARES = /\bln\s+-\w*s\w*\s[^#;]*(node_modules|(?<!process|meta)\.env\b)|\bsymlink(?:Sync)?\([^#;]*(node_modules|(?<!process|meta)\.env\b)/;

function sharedByCompose(file, text) {
  return text.split('\n').flatMap((line, i) => {
    const container = /^\s+container_name:\s*(?!.*\$\{)\S/.test(line) && 'a fixed container name';
    const project = /^name:\s*(?!.*\$\{)\S/.test(line) && 'a fixed compose project name';
    return container || project ? [{ file, line: i + 1, what: container || project }] : [];
  });
}

/** What two real working trees of this repository share. Values are compared and never returned. */
function comparedTrees(project, files) {
  const [main, ...linked] = worktrees(project.root);
  if (!main || linked.length === 0) return null;
  const envFiles = files.filter(isEnvFile).filter((file) => !/example|sample|template/i.test(file));
  const read = (path) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return null;
    }
  };
  const isLink = (path) => {
    try {
      return lstatSync(path).isSymbolicLink();
    } catch {
      return false;
    }
  };
  return linked.map((tree) => {
    const same = [];
    let compared = 0;
    for (const file of envFiles) {
      const [a, b] = [read(join(main, file)), read(join(tree, file))];
      if (a === null || b === null) continue;
      const result = sameValues(a, b, (name) => DATABASE_NAME.test(name));
      compared += result.compared;
      same.push(...result.same.map((name) => `${file}  ${name}`));
    }
    const links = ['node_modules', ...envFiles].filter((file) => isLink(join(tree, file)));
    return { tree: basename(tree), compared, same, links };
  });
}

export function collectIsolation(project, machine) {
  const { files: everything, notes } = project.walk();
  // Generated copies of the project (sandboxes, other working trees) are ignored by git and are not its own.
  const own = ownOf(project);
  const files = own ? everything.filter((file) => own.has(file) || ((isEnvFile(file) || file === '.claude/settings.local.json') && repositoryOfFile(project, file) === '')) : everything;
  const read = (file) => {
    try {
      return project.read(file);
    } catch {
      return null;
    }
  };
  const facts = { stops: [], servers: [], databases: [], shares: [], setup: [], jobs: [], switches: [], truncated: notes.truncated, trees: null };
  const seenByCompose = (file) => COMPOSE.test(file) && !PRODUCTION.test(file);
  for (const file of files) {
    if (TEST.test(file) || /\.md$/.test(file)) continue;
    const manifest = posix.basename(file) === 'package.json';
    const code = CODE.test(file);
    const shell = SHELL.test(file);
    const compose = seenByCompose(file);
    const tool = /(?:^|\/)(?:\.worktreeinclude|\.config\/wt\.toml|\.cursor\/worktrees\.json|\.claude\/settings(?:\.local)?\.json)$/.test(file);
    if (!manifest && !code && !shell && !compose && !tool && !isEnvFile(file)) continue;
    const text = read(file);
    if (text === null) continue;
    const lines = text.split('\n');
    const lineOf = (part) => text.slice(0, Math.max(0, text.indexOf(part))).split('\n').length;

    if (manifest) {
      let scripts = [];
      try {
        scripts = scriptsOf(parseJson(text));
      } catch {
        facts.servers.push({ file, line: null, name: 'package.json', state: 'unknown' });
      }
      for (const [name, command] of scripts) {
        const line = lineOf(`"${name}"`);
        const stops = strangersStopped(command);
        if (stops) facts.stops.push({ file, line, what: stops });
        if (SHARES.test(command)) facts.shares.push({ file, line, what: 'links env files or packages' });
        const state = DEV.test(name) ? devServer(command, posix.dirname(file), files, read) : null;
        if (state) facts.servers.push({ file, line, name, state });
      }
    }
    if (code || shell) {
      lines.forEach((content, i) => {
        const stops = shell || RUNS.test(content) ? strangersStopped(content) : null;
        if (stops) facts.stops.push({ file, line: i + 1, what: stops });
        if (!COMMENT.test(content) && SHARES.test(content)) facts.shares.push({ file, line: i + 1, what: 'links env files or packages' });
      });
      if (/worktree|git-common-dir/i.test(text) && /CREATE DATABASE|createdb|(?<!process|meta)\.env\b/i.test(text)) facts.setup.push(file);
    }
    if (code) {
      if (JOB_LIBRARY.test(text)) facts.jobs.push(file);
      facts.switches.push(...jobSwitches(file, text));
    }
    if (compose) {
      if (DATABASE_IMAGE.test(text)) facts.databases.push(file);
      facts.shares.push(...sharedByCompose(file, text));
    }
    if (isEnvFile(file) && DATABASE_LINE.test(text)) facts.databases.push(file);
    if (tool) {
      if (file.endsWith('.worktreeinclude')) {
        const line = lines.findIndex((content) => /^[^#!]*\.env/.test(content));
        if (line !== -1) facts.shares.push({ file, line: line + 1, what: 'copies env files into every new tree' });
      } else if (/symlinkDirectories/.test(text) && /symlinkDirectories"\s*:\s*\[[^\]]*node_modules/.test(text)) {
        facts.shares.push({ file, line: lineOf('symlinkDirectories'), what: 'links packages into every new tree' });
      }
      if (/WorktreeCreate|^\[(?:pre|post)-(?:start|create)\]|setup-worktree/m.test(text)) facts.setup.push(file);
    }
  }
  // The script that prepares a tree may switch the job off there; only one that names the switch counts.
  for (const found of facts.switches) found.setup = facts.setup.find((file) => found.name && new RegExp(`\\b${found.name}\\b`).test(read(file) ?? '')) ?? null;
  if (machine) facts.trees = comparedTrees(project, files);
  return facts;
}
