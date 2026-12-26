import { spawnSync } from 'node:child_process';

/** Scopes per account of the `gh` program. Its token is never asked for, so it is never here. */
export function parseAuthStatus(text) {
  const accounts = [];
  for (const line of text.split('\n')) {
    const account = /Logged in to (\S+) (?:account|as) (\S+)/.exec(line);
    if (account) accounts.push({ host: account[1], name: account[2], scopes: null, active: false });
    if (/Active account:\s*true/.test(line) && accounts.length > 0) accounts.at(-1).active = true;
    const scopes = /Token scopes:\s*(.*)$/.exec(line);
    if (scopes && accounts.length > 0) accounts.at(-1).scopes = [...scopes[1].matchAll(/[a-z_]+(?::[a-z_]+)?/g)].map(([scope]) => scope);
  }
  return accounts;
}

export function collectGitHub(home) {
  const result = spawnSync('gh', ['auth', 'status'], { cwd: home, encoding: 'utf8', timeout: 20_000 });
  const installed = result.error?.code !== 'ENOENT';
  if (installed && result.error) throw Object.assign(new Error('gh failed'), { code: 'GH_FAILED' });
  return {
    installed,
    accounts: installed ? parseAuthStatus(`${result.stdout}\n${result.stderr}`) : [],
    tokenInEnvironment: ['GH_TOKEN', 'GITHUB_TOKEN'].filter((name) => process.env[name]),
  };
}
