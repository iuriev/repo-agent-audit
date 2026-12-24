import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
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

export function collectProtection(root, home, wanted) {
  let url;
  try {
    url = git(root, ['config', '--local', '--no-includes', '--get', 'remote.origin.url']);
  } catch {
    return null;
  }
  const repository = repositoryOf(url, home);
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
