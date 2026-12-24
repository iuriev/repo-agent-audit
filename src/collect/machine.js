import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseJson, readBigFile, readOwn } from './files.js';
import { SKIPS_QUESTIONS } from './claude.js';
import { classifyValue, findFilledKeys, findKeysInFreeText, findTokens } from './secrets.js';

const DATABASE_PORTS = { 5432: 'PostgreSQL', 3306: 'MySQL', 27017: 'MongoDB', 6379: 'Redis', 1433: 'SQL Server' };
const PROFILES = ['.zshrc', '.zprofile', '.zshenv', '.bashrc', '.bash_profile', '.profile'];

/** 'none' | 'passphrase' | 'hardware', read from the key's own header. Null when it is not a private key. */
export function keyProtection(text) {
  const header = /-----BEGIN ((?:[A-Z]+ )?)PRIVATE KEY-----([\s\S]*?)-----END/.exec(text);
  if (!header) return null;
  if (header[1] !== 'OPENSSH ') return header[1] === 'ENCRYPTED ' || /Proc-Type: 4,ENCRYPTED/.test(header[2]) ? 'passphrase' : 'none';
  const bytes = Buffer.from(header[2].replace(/\s/g, ''), 'base64');
  const magic = 'openssh-key-v1\0'.length;
  const cipher = bytes.subarray(magic + 4, magic + 4 + bytes.readUInt32BE(magic)).toString('latin1');
  if (/sk-(?:ssh|ecdsa)-/.test(bytes.subarray(0, 400).toString('latin1'))) return 'hardware';
  return cipher === 'none' ? 'none' : 'passphrase';
}

function sshKeys(home) {
  const dir = join(home, '.ssh');
  const list = (path, prefix) => {
    try {
      return readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() && prefix === '' ? list(join(path, entry.name), `${entry.name}/`) : [prefix + entry.name],
      );
    } catch {
      return [];
    }
  };
  return list(dir, '').flatMap((name) => {
    if (name.endsWith('.pub')) return [];
    const protection = keyProtection(readOwn(join(dir, name)) ?? '');
    return protection ? [{ name: `~/.ssh/${name}`, protection }] : [];
  });
}

function agentKeys() {
  if (!process.env.SSH_AUTH_SOCK) return 0;
  const result = spawnSync('ssh-add', ['-l'], { encoding: 'utf8', timeout: 5_000 });
  if (result.error || result.status === 2) return null;
  return result.status === 1 ? 0 : result.stdout.split('\n').filter((line) => line && !/-SK\)$/.test(line)).length;
}

function sshForwards(home) {
  const text = readOwn(join(home, '.ssh/config')) ?? '';
  return text.split('\n').flatMap((content, i) => {
    const port = /^\s*LocalForward[\s=]+(?:\S*:)?(\d+)\s/i.exec(content)?.[1];
    return port && DATABASE_PORTS[port] ? [{ line: i + 1, port: Number(port), database: DATABASE_PORTS[port] }] : [];
  });
}

function credentialFiles(home) {
  const found = [];
  // Being there and not empty is evidence enough, so the cloud credentials are never opened.
  for (const path of ['.aws/credentials', '.config/gcloud/application_default_credentials.json']) {
    try {
      if (statSync(join(home, path)).size > 0) found.push(`~/${path}`);
    } catch {
      // No such file.
    }
  }
  const check = (path, test) => {
    const text = readOwn(join(home, path));
    if (text !== null && test(text)) found.push(`~/${path}`);
  };
  const filled = (pattern) => (text) => [...text.matchAll(pattern)].some((m) => classifyValue(m[1]) === 'filled');
  check('.npmrc', filled(/_(?:authToken|auth|password)\s*=\s*(\S+)/g));
  check('.git-credentials', filled(/:\/\/[^:\s]*:([^@\s]+)@/g));
  check('.netrc', filled(/\bpassword\s+(\S+)/g));
  check('.config/gh/hosts.yml', filled(/oauth_token:\s*(\S+)/g));
  check('.docker/config.json', (text) => {
    try {
      return Object.values(parseJson(text)?.auths ?? {}).some((entry) => entry?.auth);
    } catch {
      return false;
    }
  });
  check('.kube/config', filled(/(?:token|client-key-data|password):\s*(\S+)/g));
  return found;
}

function profileKeys(home) {
  return PROFILES.flatMap((name) => {
    const text = readOwn(join(home, name));
    if (text === null) return [];
    const lines = new Map([...findTokens(text), ...findFilledKeys(text)].map((hit) => [hit.line, hit]));
    return [...lines.values()].map((hit) => ({ file: `~/${name}`, ...hit }));
  });
}

function traces(home, root) {
  const files = ['.zsh_history', '.bash_history', '.claude/history.jsonl'].map((name) => [`~/${name}`, join(home, name)]);
  const logs = join(home, '.claude/projects', root.replace(/[^a-zA-Z0-9]/g, '-'));
  try {
    for (const name of readdirSync(logs, { recursive: true })) if (/\.(?:jsonl|json|txt|md)$/.test(name)) files.push(['the session logs of this project', join(logs, name)]);
  } catch {
    // Claude Code has not worked in this project.
  }
  const found = new Map();
  let unread = 0;
  for (const [label, path] of files) {
    try {
      if (!statSync(path).isFile()) continue;
    } catch {
      continue;
    }
    try {
      readBigFile(path, (text, limit) => {
        for (const name of findKeysInFreeText(text, limit)) found.set(label, new Set([...(found.get(label) ?? []), name]));
      });
    } catch {
      unread += 1;
    }
  }
  return { found: [...found].map(([file, names]) => ({ file, names: [...names].sort() })), unread };
}

export function collectMachine(home, root) {
  const bypassProfiles = PROFILES.flatMap((name) =>
    (readOwn(join(home, name)) ?? '').split('\n').flatMap((line, i) => (/^\s*#/.test(line) || !SKIPS_QUESTIONS.test(line) ? [] : [{ file: `~/${name}`, line: i + 1 }])),
  );
  return { sshKeys: sshKeys(home), agentKeys: agentKeys(), forwards: sshForwards(home), credentialFiles: credentialFiles(home), profileKeys: profileKeys(home), traces: traces(home, root), bypassProfiles };
}
