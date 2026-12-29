// Which files use a key, which server the project speaks of, and where it is hosted: names that make a finding concrete.
import { isEnvFile } from './git.js';
import { ownOfAll } from './repositories.js';

const NOT_CODE = /(?:\.(?:mdx?|txt|lock|csv|svg|snap|diff|patch|log|orig|rej)|(?:^|[/.])(?:test|spec)\.\w+|\.example)$|(?:^|\/)(?:tests?|__tests__|fixtures|openspec|\.github)\//;
const LOGIN = /\b(?:ssh|scp|rsync)\b[^\n]*?\b([\w-]+)@([A-Za-z0-9][\w.-]*)/g;
const HOSTINGS = [
  ['DigitalOcean', /digitalocean|\bdroplet/i, 'https://cloud.digitalocean.com: Droplets, the server, Access'],
  ['Hetzner', /\bhetzner/i, 'https://console.hetzner.cloud: the server, Console'],
  ['OVH', /\bovh(?:cloud)?\b/i, 'the control panel of OVH'],
  ['Linode', /\blinode\b/i, 'https://cloud.linode.com: the server'],
  ['Vultr', /\bvultr\b/i, 'my.vultr.com: the server'],
];

/** The path as a whole: `.ssh/id` is not `.ssh/id_old`. */
const mentionsPath = (text, path) => text.split(path).slice(1).some((after) => !/^[\w.-]/.test(after));

export function collectMentions(project, names, hosts, sshKeys, hostKeys = []) {
  // A project may write the address where the owner's settings have a name.
  const nameOf = (host) => (hosts.includes(host) ? host : hostKeys.find((known) => known.addresses.includes(host.replace(/\.$/, '')))?.name);
  // What git ignores is not the project's own: reviews, reports and other leftovers would be named as users of a key.
  const own = ownOfAll(project);
  const uses = Object.fromEntries(names.map((name) => [name, []]));
  const keyUses = Object.fromEntries(sshKeys.map((name) => [name, []]));
  const servers = new Map();
  const hostings = new Map();
  for (const file of project.walk().files) {
    // A second working tree holds the same files again.
    if (isEnvFile(file) || file.startsWith('.claude/worktrees/') || (own && !own.has(file))) continue;
    let text;
    try {
      text = project.read(file);
    } catch {
      continue;
    }
    if (text === null) continue;
    if (!NOT_CODE.test(file)) for (const name of names) if (new RegExp(`(?<!\\w)${name}(?!\\w)`).test(text)) uses[name].push(file);
    if (!NOT_CODE.test(file)) for (const name of sshKeys) if (mentionsPath(text, name.replace(/^~\//, ''))) keyUses[name].push(file);
    for (const [, user, host] of text.matchAll(LOGIN)) {
      const name = user === 'git' ? null : nameOf(host);
      if (name && !servers.has(name)) servers.set(name, file);
    }
    for (const [hosting, word] of HOSTINGS) if (word.test(text)) hostings.set(hosting, [...(hostings.get(hosting) ?? []), file]);
  }
  // The one that most files speak of; a single remark in passing would be a guess.
  const [hosting, files] = [...hostings].sort((a, b) => b[1].length - a[1].length)[0] ?? [];
  return {
    uses,
    keyUses,
    servers: [...servers].map(([name, file]) => ({ name, file })),
    hosting: files?.length > 1 ? { name: hosting, console: HOSTINGS.find(([name]) => name === hosting)[2] } : null,
  };
}
