import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { parseJson, readBigFile, readOwn } from './files.js';
import { SKIPS_QUESTIONS } from './claude.js';
import { classifyValue, findFilledKeys, findTokens, keysInFreeText, knownValues, safeLabel } from './secrets.js';
import { inContainer, Sessions } from './sessions.js';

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

const HOST_NAME = /^[A-Za-z][\w.-]{0,60}$/;

/**
 * Names that the owner gave to servers, each with its address and the key that the settings name for it.
 * An address is never shown, it says nothing to a reader: it only tells which name a project means by it.
 */
function sshHosts(home) {
  const hosts = [];
  let block = [];
  for (const line of (readOwn(join(home, '.ssh/config')) ?? '').split('\n')) {
    const [, word, value] = /^\s*(\w+)[ \t=]+(.*?)\s*$/.exec(line) ?? [];
    if (/^host$/i.test(word ?? '')) {
      const all = value.split(/\s+/);
      const addresses = all.filter((name) => /^[\d.:a-f]+$/i.test(name) && /\d/.test(name));
      block = all.filter((name) => HOST_NAME.test(name)).map((name) => ({ name, addresses: [...addresses], key: null }));
      hosts.push(...block);
    } else if (/^hostname$/i.test(word ?? '')) block.forEach((host) => host.addresses.push(value));
    else if (/^identityfile$/i.test(word ?? '')) block.forEach((host) => (host.key ??= value.replace(/^["']|["']$/g, '').replace(/^\$HOME\//, '~/')));
  }
  return hosts;
}

/** Names of the places that rclone can open from here without asking anybody. */
function cloudFolders(text) {
  return text.split(/^(?=\[)/m).flatMap((part) => {
    const name = /^\[([\w .@+-]{1,60})\]/.exec(part)?.[1];
    return name && /^(?:token|pass|key|secret_access_key|service_account_credentials)\s*=\s*\S{8,}/m.test(part) ? [name] : [];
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
  check('.config/rclone/rclone.conf', (text) => cloudFolders(text).length > 0);
  check('.s3cfg', filled(/^secret_key\s*=\s*(\S+)/gm));
  for (const path of ['.config/doctl/config.yaml', 'Library/Application Support/doctl/config.yaml']) check(path, filled(/^\s*access-token:\s*(\S+)/gm));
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

/** When and where a line of a history was written. The folder tells where a key was seen, not whose it is. */
export function originOf(line) {
  const seconds = /^: (\d{9,11}):/.exec(line)?.[1];
  const time = seconds ? Number(seconds) * 1000 : Number(/"timestamp":(\d{12,14})\b/.exec(line)?.[1]);
  const folder = [...line.matchAll(/"project":"([^"]+)"/g)].at(-1)?.[1];
  const day = time ? new Date(time).toISOString().slice(0, 10) : /"timestamp":"(\d{4}-\d\d-\d\d)T/.exec(line)?.[1];
  return { day: day ?? '', folder: folder ? safeLabel(basename(folder)) : null };
}

const LOGS = 'the session logs of this project';
const logFolder = (home, root) => join(home, '.claude/projects', root.replace(/[^a-zA-Z0-9]/g, '-'));

export function historyFiles(home, root) {
  const files = ['.zsh_history', '.bash_history', '.claude/history.jsonl'].map((name) => [`~/${name}`, join(home, name)]);
  const logs = logFolder(home, root);
  try {
    for (const name of readdirSync(logs, { recursive: true })) if (/\.(?:jsonl|json|txt|md)$/.test(name)) files.push([LOGS, join(logs, name)]);
  } catch {
    // Claude Code has not worked in this project.
  }
  return files;
}

/** The env files of the project and of its direct folders, as they are now. Samples hold no values. */
function envFilesNow(root) {
  const texts = [];
  const isEnv = (name) => /^\.env(?:\..+)?$/.test(name) && !/\.(?:example|sample|template|dist)$/.test(name);
  const look = (dir, deeper) => {
    let names = [];
    try {
      names = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of names.slice(0, 2_000)) {
      if (entry.isFile() && isEnv(entry.name)) texts.push(readOwn(join(dir, entry.name)) ?? '');
      else if (deeper && entry.isDirectory() && !/^(?:node_modules|\.git)$/.test(entry.name)) look(join(dir, entry.name), false);
    }
  };
  look(root, true);
  return texts;
}

function traces(home, root) {
  const seen = new Map();
  const known = knownValues(envFilesNow(root));
  // What the owner typed into a shell or a prompt is taken at its word. A session log holds all that an agent read and
  // printed, code and test values included: there a name with a value counts only when the value is in use now.
  const saw = (file, { name, sure }, { day, folder }) => {
    const key = JSON.stringify([file, name, folder]);
    const before = seen.get(key);
    seen.set(key, { file, name, folder, day: before && before.day > day ? before.day : day, sure: sure || file !== LOGS || Boolean(before?.sure), fromLog: file === LOGS });
  };
  const sessions = new Sessions();
  let unread = 0;
  for (const [label, path] of historyFiles(home, root)) {
    let time;
    try {
      const stat = statSync(path);
      if (!stat.isFile()) continue;
      time = stat.mtimeMs;
    } catch {
      continue;
    }
    try {
      readBigFile(path, (text, limit) => {
        if (label === LOGS) sessions.read(relative(logFolder(home, root), path), text, time);
        const whole = new Map();
        for (const key of keysInFreeText(text, limit, known)) whole.set(key.name, { name: key.name, sure: key.sure || Boolean(whole.get(key.name)?.sure) });
        if (whole.size === 0) return;
        for (const line of text.split('\n')) {
          for (const key of keysInFreeText(line, line.length, known)) {
            saw(label, key, originOf(line));
            whole.delete(key.name);
          }
        }
        for (const key of whole.values()) saw(label, key, { day: '', folder: null });
      });
    } catch {
      unread += 1;
    }
  }
  return { seen: [...seen.values()], unread, sessions: sessions.facts() };
}

/** What a repository inside the project needs of the machine. The logs and keys are read once, for the whole project. */
export const machineAlone = (home) => ({ sshKeys: [], hosts: [], hostKeys: [], credentialFiles: credentialFiles(home), cloudFolders: cloudFolders(readOwn(join(home, '.config/rclone/rclone.conf')) ?? ''), traces: { seen: [], sessions: null } });

export function collectMachine(home, root) {
  const bypassProfiles = PROFILES.flatMap((name) =>
    (readOwn(join(home, name)) ?? '').split('\n').flatMap((line, i) => (/^\s*#/.test(line) || !SKIPS_QUESTIONS.test(line) ? [] : [{ file: `~/${name}`, line: i + 1 }])),
  );
  return { sshKeys: sshKeys(home), agentKeys: agentKeys(), forwards: sshForwards(home), hosts: sshHosts(home).map((host) => host.name), hostKeys: sshHosts(home), credentialFiles: credentialFiles(home), profileKeys: profileKeys(home), cloudFolders: cloudFolders(readOwn(join(home, '.config/rclone/rclone.conf')) ?? ''), traces: traces(home, root), bypassProfiles, container: inContainer() };
}
