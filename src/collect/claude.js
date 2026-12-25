import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseJson, readOwn } from './files.js';
import { safeKeyName, safeLabel, secretKind } from './secrets.js';

const RUNNERS = new Set(['bash', 'sh', 'zsh', 'node', 'npx', 'tsx', 'bunx', 'deno', 'python', 'python3', 'ruby', 'perl', 'php', 'eval', 'env', 'sudo', 'xargs', 'ssh', 'docker', 'make', 'osascript', 'nohup', 'timeout', 'time', 'watch']);
const RUNNER_PAIRS = new Set(['npm run', 'npm exec', 'npm x', 'pnpm run', 'pnpm exec', 'pnpm dlx', 'yarn run', 'yarn dlx', 'bun run', 'bun x', 'uv run', 'docker exec', 'docker run', 'docker compose', 'bash -c', 'sh -c', 'zsh -c', 'python -c', 'python3 -c', 'node -e', 'find -exec', 'git -c']);
const GUARD = /permissionDecision["'\s:=]+(?:deny|ask)|["'](?:deny|block)["']|\bexit\s+2\b|exit\(\s*2\s*\)/;
// `claude --help`, 2.1.358, 2026-12-24.
export const SKIPS_QUESTIONS = /--dangerously-skip-permissions|--permission-mode[= ]+["']?bypassPermissions/;
const GATES = ['PreToolUse', 'PermissionRequest'];

/** The program an allow rule hands over completely, or null for a narrow rule. */
export function broadProgram(rule) {
  if (rule === 'Bash' || /^Bash\(\s*\*\s*\)$/.test(rule)) return 'any command';
  const inner = /^Bash\((.*?)(?::\*|\s*\*)\)$/s.exec(rule)?.[1]?.trim();
  if (/^Bash\(\s*\*/.test(rule)) return 'any command';
  if (inner === undefined) return null;
  if (inner === '' || inner.startsWith('*')) return 'any command';
  const words = inner.split(/\s+/);
  if (words.length === 1 && RUNNERS.has(words[0])) return words[0];
  return words.length === 2 && RUNNER_PAIRS.has(words.join(' ')) ? words.join(' ') : null;
}

function lineOf(text, value) {
  const index = text.indexOf(JSON.stringify(value));
  return index === -1 ? null : text.slice(0, index).split('\n').length;
}

function readSettings(label, text, readScript) {
  if (text === null) return null;
  const settings = parseJson(text) ?? {};
  const rules = Object.entries(settings.permissions ?? {})
    .filter(([list]) => ['allow', 'ask', 'deny'].includes(list))
    .flatMap(([list, entries]) => (Array.isArray(entries) ? entries : []).filter((r) => typeof r === 'string').map((rule) => ({ list, rule })));
  const hooks = GATES.flatMap((event) => settings.hooks?.[event] ?? [])
    .flatMap((group) => group?.hooks ?? [])
    .map((hook) => {
      const command = [hook.command, ...(hook.args ?? [])].filter((part) => typeof part === 'string').join(' ');
      const scripts = hook.type === 'command' ? readScript(command) : { text: '', missing: true };
      const guard = GUARD.test(command) || GUARD.test(scripts.text);
      return { line: hook.command ? lineOf(text, hook.command) : null, guard: guard ? 'yes' : scripts.missing ? 'unknown' : 'no', blocksOnFailure: hook.onFailure === 'block' };
    });
  return {
    label,
    broadRules: rules.filter((r) => r.list === 'allow').map(({ rule }) => ({ program: broadProgram(rule), line: lineOf(text, rule) })).filter((r) => r.program),
    secretRules: rules.map(({ rule }) => ({ kind: secretKind(rule), line: lineOf(text, rule) })).filter((r) => r.kind),
    secretEnv: Object.entries(settings.env ?? {}).filter(([name, value]) => secretKind(String(value), name)).map(([name]) => safeKeyName(name)),
    deny: rules.filter((r) => r.list === 'deny').map(({ rule }) => ({ rule, line: lineOf(text, rule) })),
    hooks,
    sandbox: settings.sandbox ?? null,
    approvesEveryServer: settings.enableAllProjectMcpServers === true,
    mode: settings.permissions?.defaultMode ?? null,
    bypassAccepted: settings.skipDangerousModePermissionPrompt === true,
    plugins: Object.entries(settings.enabledPlugins ?? {}).filter(([, on]) => on).map(([name]) => safeLabel(name)),
  };
}

function servers(label, map) {
  return Object.entries(map ?? {}).map(([name, server]) => {
    const literals = ['env', 'headers'].flatMap((field) =>
      Object.entries(server?.[field] ?? {}).filter(([key, value]) => secretKind(String(value), key)).map(([key]) => safeKeyName(key)),
    );
    const args = (server?.args ?? []).map(String);
    if (secretKind(args.join(' '))) literals.push('an argument');
    if (server?.url && secretKind(String(server.url))) literals.push('the address');
    const launcher = [server?.command, ...args].map(String);
    const runs = launcher.findIndex((word) => /(?:^|\/)(?:npx|bunx|uvx|pnpx)$/.test(word) || word === 'dlx');
    const pkg = runs === -1 ? undefined : launcher.slice(runs + 1).find((word) => !word.startsWith('-'));
    return { label, name: safeLabel(name), literals, unpinned: pkg !== undefined && !/.@\d/.test(pkg) && !/==\d/.test(pkg) };
  });
}

/** What an installed plugin brings that runs: its version, the events of its hooks, its servers. */
export function installedPlugins(home) {
  const found = new Map();
  try {
    for (const [name, copies] of Object.entries(parseJson(readOwn(join(home, '.claude/plugins/installed_plugins.json')) ?? '{}')?.plugins ?? {})) {
      const copy = copies?.at?.(-1);
      if (typeof copy?.installPath !== 'string') continue;
      const read = (file) => {
        try {
          return parseJson(readOwn(join(copy.installPath, file)) ?? '{}') ?? {};
        } catch {
          return {};
        }
      };
      const [manifest, hooks, mcp] = [read('.claude-plugin/plugin.json'), read('hooks/hooks.json'), read('.mcp.json')];
      const events = [hooks.hooks, manifest.hooks?.hooks ?? manifest.hooks].flatMap((map) => (map && typeof map === 'object' && !Array.isArray(map) ? Object.keys(map) : []));
      const names = [mcp.mcpServers ?? mcp, manifest.mcpServers].flatMap((map) => (map && typeof map === 'object' && !Array.isArray(map) ? Object.keys(map) : []));
      found.set(name, { path: copy.installPath, commit: typeof copy.gitCommitSha === 'string' ? copy.gitCommitSha : '', version: /^[\w.+-]{1,40}$/.test(copy.version ?? '') ? copy.version : null, events: [...new Set(events)].map(safeLabel), servers: [...new Set(names)].map(safeLabel) });
    }
  } catch {
    // The list is missing or broken: the plugins are still named, without what they bring.
  }
  return found;
}

/** What Claude Code will use: the project's own files, and the owner's when `home` is given. */
export function collectClaude(project, home) {
  const readScript = (command) => {
    let text = '';
    let missing = false;
    for (const [, path] of command.matchAll(/((?:\$\{?(?:HOME|CLAUDE_PROJECT_DIR)[^/\s]*\}?|~|\.{1,2})?\/?[\w.@/-]*[\w-]\.(?:py|js|mjs|cjs|ts|sh|rb))\b/g)) {
      const own = path.replace(/^(?:\$\{?HOME[^/]*\}?|~)\//, '');
      let content = null;
      if (own !== path) content = home ? readOwn(join(home, own)) : null;
      else if (path.startsWith('/')) content = home ? readOwn(path) : null;
      else content = project.read(path.replace(/^\$\{?CLAUDE_PROJECT_DIR[^/]*\}?\//, '').replace(/^\.\//, ''));
      if (content === null) missing = true;
      else text += `\n${content}`;
    }
    return { text, missing };
  };
  const sources = [
    ['.claude/settings.json', () => project.read('.claude/settings.json')],
    ['.claude/settings.local.json', () => project.read('.claude/settings.local.json')],
    ...(home ? [['~/.claude/settings.json', () => readOwn(join(home, '.claude/settings.json'))]] : []),
  ];
  const settings = [];
  const broken = [];
  for (const [label, read] of sources) {
    try {
      const facts = readSettings(label, read(), readScript);
      if (facts) settings.push(facts);
    } catch {
      broken.push(label);
    }
  }
  const mcp = [];
  try {
    mcp.push(...servers('.mcp.json', parseJson(project.read('.mcp.json') ?? '{}')?.mcpServers));
  } catch {
    broken.push('.mcp.json');
  }
  if (home) {
    try {
      const own = parseJson(readOwn(join(home, '.claude.json')) ?? '{}');
      mcp.push(...servers('~/.claude.json', own?.mcpServers), ...servers('~/.claude.json', own?.projects?.[project.root]?.mcpServers));
    } catch {
      broken.push('~/.claude.json');
    }
  }
  return { settings, mcp, broken, installed: home ? installedPlugins(home) : new Map(), container: existsSync(join(project.root, '.devcontainer')) };
}

/** Installed plugins that are switched on, for the reader: { name, path }. */
export function pluginFolders(project, home) {
  const names = new Set();
  for (const read of [() => project.read('.claude/settings.json'), () => project.read('.claude/settings.local.json'), () => readOwn(join(home, '.claude/settings.json'))]) {
    try {
      for (const [name, on] of Object.entries(parseJson(read() ?? '{}')?.enabledPlugins ?? {})) if (on) names.add(name);
    } catch {
      // The scanner reports the broken file.
    }
  }
  return [...installedPlugins(home)].filter(([name]) => names.has(name)).map(([name, { path }]) => ({ name: safeLabel(name), path }));
}
