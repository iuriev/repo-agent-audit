import { spawnSync } from 'node:child_process';
import { basename, join } from 'node:path';
import { readOwn } from './files.js';
import { git } from './git.js';

const NAME = /^[\w.-]+$/;

/** An address may use a short host name from the owner's SSH settings. */
function realHost(host, home) {
  if (host === 'github.com') return host;
  let active = false;
  for (const line of (readOwn(join(home, '.ssh/config')) ?? '').split('\n')) {
    const [, key, value] = /^\s*(\w+)[\s=]+(.*?)\s*$/.exec(line) ?? [];
    if (/^host$/i.test(key ?? '')) active = value.split(/\s+/).includes(host);
    else if (active && /^hostname$/i.test(key ?? '')) return value;
  }
  return host;
}

export function repositoryOf(url, home) {
  const match = /^(?:https?:\/\/(?:[^@/]*@)?|ssh:\/\/(?:[^@/]*@)?|[^@/:]*@)?([^/:@]+)(?::\d+)?[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!match || ![match[2], match[3]].every((part) => NAME.test(part) && !/^\.+$/.test(part))) return null;
  return realHost(match[1], home) === 'github.com' ? `${match[2]}/${match[3]}` : null;
}

function ask(home, path) {
  const result = spawnSync('gh', ['api', '--hostname', 'github.com', '--method', 'GET', path], { cwd: home, encoding: 'utf8', timeout: 20_000, maxBuffer: 20_000_000 });
  if (result.error) return { failed: true };
  try {
    return { failed: result.status !== 0, body: JSON.parse(result.stdout) };
  } catch {
    return { failed: true };
  }
}

/** Reads only. What GitHub demands before a branch moves: 'none', 'some' (no telling what), or 'checks'. */
export function describeProtection(branch, rules) {
  // The free plan has no rules for a private repository and says so (seen 2026-12-24).
  const noPlan = rules.failed && /Upgrade to GitHub/.test(rules.body?.message ?? '');
  if (branch.failed || (rules.failed && !noPlan)) return null;
  const active = Array.isArray(rules.body) ? rules.body : [];
  const demands = active.filter((rule) => ['pull_request', 'required_status_checks', 'update', 'merge_queue', 'workflows'].includes(rule?.type));
  const classic = branch.body?.protected === true && branch.body?.protection?.enabled !== false;
  const classicChecks = (branch.body?.protection?.required_status_checks?.contexts ?? []).length > 0;
  return {
    strength: demands.length > 0 || classicChecks ? 'checks' : classic ? 'some' : 'none',
    ownersReview: demands.some((rule) => rule.type === 'pull_request' && rule.parameters?.require_code_owner_review === true),
    noPlan,
  };
}

/** Whether the sign-in that gh uses is shown this repository at all: true, false, or null when GitHub gave no clear answer. */
export function seesRepository(repository, home) {
  if (!repository) return null;
  const answer = ask(home, `repos/${repository}`);
  if (!answer.failed) return true;
  return String(answer.body?.status) === '404' ? false : null;
}

/** What an account may do in this repository: GitHub is asked by the account in use, no token of another is touched. */
export function accessOf(repository, home, account) {
  if (!repository || !NAME.test(account)) return null;
  const answer = ask(home, `repos/${repository}/collaborators/${account}/permission`);
  return !answer.failed && ['none', 'read', 'write', 'admin'].includes(answer.body?.permission) ? answer.body.permission : null;
}

const TOKEN_NAMES = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'];

/** The saved token of one sign-in, for `tokenWrites` alone: it stays in memory and is never printed. */
export function tokenOf(home, account) {
  if (!NAME.test(account)) return null;
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !TOKEN_NAMES.includes(name)));
  const result = spawnSync('gh', ['auth', 'token', '--hostname', 'github.com', '--user', account], { cwd: home, env, encoding: 'utf8', timeout: 20_000 });
  const token = result.error || result.status !== 0 ? '' : result.stdout.trim();
  return /^\S+$/.test(token) ? token : null;
}

/**
 * Whether a token may write the code of this repository: true, false, or null when GitHub gave no clear answer.
 * Only with --try-write. It asks GitHub to make a commit out of nothing, which cannot be made, so nothing changes:
 * a token that only reads is refused with 403 (seen 2026-12-28), one that may write gets as far as 422.
 * `seen` says that another sign-in is shown the repository: then 404 means that this token is not.
 */
export function tokenWrites(repository, home, token, seen = false) {
  if (!repository || !token) return null;
  const result = spawnSync('gh', ['api', '--hostname', 'github.com', '--method', 'POST', `repos/${repository}/git/commits`, '--input', '-'], { cwd: home, env: { ...process.env, GH_TOKEN: token }, input: '{}', encoding: 'utf8', timeout: 20_000, maxBuffer: 20_000_000 });
  if (result.error) return null;
  let body;
  try {
    body = JSON.parse(result.stdout);
  } catch {
    return null;
  }
  const status = String(body?.status);
  if (status === '422') return true;
  if (status === '403' && /not accessible by/i.test(body?.message ?? '')) return false;
  return status === '404' && seen ? false : null;
}

export function repositoryHere(root, home) {
  let url;
  try {
    url = git(root, ['config', '--local', '--no-includes', '--get', 'remote.origin.url']);
  } catch {
    return null;
  }
  return repositoryOf(url, home);
}

/** When each workflow last ended well after somebody started it by hand: a day, '' for never, null when unknown. */
export function lastRuns(root, home, files) {
  const repository = repositoryHere(root, home);
  return new Map(files.map((file) => {
    const answer = repository && ask(home, `repos/${repository}/actions/workflows/${encodeURIComponent(basename(file))}/runs?event=workflow_dispatch&status=success&per_page=1`);
    if (!answer || answer.failed || !Array.isArray(answer.body?.workflow_runs)) return [file, null];
    return [file, /^\d{4}-\d\d-\d\d/.exec(answer.body.workflow_runs[0]?.created_at ?? '')?.[0] ?? ''];
  }));
}

// Apps of hosting services that build a commit by themselves and say so on it.
const HOSTING_APPS = { 'cloudflare-workers-and-pages': 'Cloudflare', 'cloudflare-pages': 'Cloudflare', vercel: 'Vercel', netlify: 'Netlify', render: 'Render' };

/**
 * Reads only. Which hosting service built the newest commit of the default branch: a check that its app left on
 * that very commit is proof that it builds from git. An empty list when none did, null when GitHub gave no answer.
 */
export function hostingBuilds(root, home) {
  const repository = repositoryHere(root, home);
  const branch = repository && ask(home, `repos/${repository}`).body?.default_branch;
  if (typeof branch !== 'string' || !NAME.test(branch.replaceAll('/', '-'))) return null;
  const answer = ask(home, `repos/${repository}/commits/${encodeURIComponent(branch)}/check-runs?per_page=100`);
  if (answer.failed || !Array.isArray(answer.body?.check_runs)) return null;
  const seen = new Map();
  for (const run of answer.body.check_runs) {
    const service = HOSTING_APPS[run?.app?.slug];
    if (service && /^[0-9a-f]{40}$/.test(run.head_sha ?? '') && !seen.has(service)) seen.set(service, { service, branch, commit: run.head_sha.slice(0, 7), ended: run.conclusion === 'success' ? 'built' : 'started to build' });
  }
  // A check of another program that ended red on the very commit that the hosting service built: it did not wait.
  const red = [...new Set(answer.body.check_runs.filter((run) => !HOSTING_APPS[run?.app?.slug] && run?.conclusion === 'failure' && /^[\w .:/()-]{1,60}$/.test(run.name ?? '')).map((run) => run.name))].sort();
  const builds = [...seen.values()].map((build) => ({ ...build, red: build.ended === 'built' ? red : [] }));
  return builds.map((build) => ({ ...build, history: builds.length > 0 ? historyOf(home, repository, branch, build.service) : null }));
}

/** How many commits are looked at: enough to tell a habit from one bad day, few enough to stay quick. */
const HISTORY = 12;

/**
 * Reads only. Of the latest commits of the branch that the hosting service built: on how many did a check of
 * another program end red. One commit can be chance; this shows whether the service waits at all.
 */
function historyOf(home, repository, branch, service) {
  const commits = ask(home, `repos/${repository}/commits?sha=${encodeURIComponent(branch)}&per_page=${HISTORY}`);
  if (commits.failed || !Array.isArray(commits.body)) return null;
  let built = 0;
  const onRed = [];
  for (const sha of commits.body.map((c) => c?.sha).filter((s) => /^[0-9a-f]{40}$/.test(s ?? ''))) {
    const runs = ask(home, `repos/${repository}/commits/${sha}/check-runs?per_page=100`);
    if (runs.failed || !Array.isArray(runs.body?.check_runs)) return null;
    if (!runs.body.check_runs.some((run) => HOSTING_APPS[run?.app?.slug] === service && run.conclusion === 'success')) continue;
    built += 1;
    const red = [...new Set(runs.body.check_runs.filter((run) => !HOSTING_APPS[run?.app?.slug] && run?.conclusion === 'failure' && /^[\w .:/()-]{1,60}$/.test(run.name ?? '')).map((run) => run.name))].sort();
    if (red.length > 0) onRed.push({ commit: sha.slice(0, 7), red });
  }
  return { built, onRed };
}

/**
 * Reads only. What GitHub knows of the workflows and this folder does not: those that are not here (another
 * branch, or this folder is behind), and the day each one last ran on a schedule. Null when GitHub gave no answer.
 */
export function remoteWorkflows(root, home, local) {
  const repository = repositoryHere(root, home);
  const list = repository && ask(home, `repos/${repository}/actions/workflows?per_page=100`);
  if (!list || list.failed || !Array.isArray(list.body?.workflows)) return null;
  const known = list.body.workflows.filter((w) => w?.state === 'active' && /^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(w.path ?? '')).map((w) => w.path);
  const runs = ask(home, `repos/${repository}/actions/runs?event=schedule&per_page=50`);
  const scheduled = new Map();
  for (const run of runs.failed || !Array.isArray(runs.body?.workflow_runs) ? [] : runs.body.workflow_runs) {
    const day = /^\d{4}-\d\d-\d\d/.exec(run?.created_at ?? '')?.[0];
    if (day && known.includes(run.path) && !(scheduled.get(run.path) > day)) scheduled.set(run.path, day);
  }
  return { missing: known.filter((path) => !local.includes(path)).sort(), scheduled };
}

export function collectProtection(root, home, wanted) {
  const repository = repositoryHere(root, home);
  if (!repository) return null;
  const branches = wanted.length > 0 ? wanted : [ask(home, `repos/${repository}`).body?.default_branch].filter((name) => typeof name === 'string');
  // The name becomes a part of an address.
  if (branches.length === 0 || branches.some((name) => name.split('/').some((part) => /^\.*$/.test(part)))) return null;
  const found = branches.map((name) => {
    const path = name.split('/').map(encodeURIComponent).join('/');
    return { name, state: describeProtection(ask(home, `repos/${repository}/branches/${path}`), ask(home, `repos/${repository}/rules/branches/${path}`)) };
  });
  return found.some(({ state }) => state === null) ? null : found.map(({ name, state }) => ({ name, ...state }));
}
