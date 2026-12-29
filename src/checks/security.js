// Every check takes facts and gives { status, found, note }. Facts hold names and places, never values.

import { realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { triedCode } from '../answers.js';
import { isEnvFile } from '../collect/git.js';
import { COPIED_PROGRAM } from '../collect/project.js';
import { safeLabel } from '../collect/secrets.js';
import { LATEST } from '../collect/sessions.js';
import { TRYABLE } from '../try.js';
import { at, fail, none, pass, question, unknown, withDetail, yours } from './results.js';

const ENDS_WITH_SEC_01 = 'Whether the values are the same cannot be seen from here: no program on this machine is shown the keys of production.';
const OWN_KEYS = 'Open the provider of each key and look: production must have a key of its own, and the local one must be another, with a spending limit where the provider has one. If they are the same value, make a new key for production.';
// Secrets of a deploy that get it to the server and say nothing about the keys of the application.
const REACHES_SERVER = /SSH|HOST|PORT|USER|REGISTRY|DOCKER|GHCR|KUBE|DEPLOY/i;
const NEEDS_MACHINE = 'Run again with --machine to look at your own files outside the project.';
export const OF_THE_MACHINE = 'A task under ~ belongs to this machine, not to this project. It counts here because it names the folder of this project. Tasks for other folders are not shown.';
const inSettings = (settings, line) => at({ file: settings.label, line });
const PROTECTION = { none: 'without a passphrase', passphrase: 'with a passphrase', hardware: 'needs the hardware key' };

const WIDELY_USED = new Set(['esbuild', 'fsevents', 'lefthook', 'workerd', 'sharp', '@swc/core', '@parcel/watcher', 'core-js', 'core-js-pure', 'husky', 'puppeteer', 'playwright', 'cypress', 'electron', 'sqlite3', 'better-sqlite3', 'bcrypt', 'node-sass', 'protobufjs', 'msw', 'nx', 'unrs-resolver', '@biomejs/biome', 'simple-git-hooks']);
/** The day and the minute of this machine's clock, so that the owner can find the session. */
const when = (time) => {
  if (!(time > 0)) return '';
  const d = new Date(time);
  const two = (n) => String(n).padStart(2, '0');
  // A log that was written minutes ago belongs to a session that is open now: the owner can find it and change its mode.
  const live = Date.now() - time < 30 * 60_000;
  return `, the latest ${live ? 'was still written' : 'ended'} on ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} at ${two(d.getHours())}:${two(d.getMinutes())}${live ? ': it is a session that is open now' : ''}`;
};
const ofSessions = (count, { total }) => `${count} of the last ${total} sessions`;
/** Where a key was seen is not whose it is, and the text must say so. */
const seenKey = ({ file, name, folder, day }) => `${name}  last seen${day ? ` on ${day}` : ''}${folder ? ` in a session of ${folder}` : ''} in ${file}`;
/** One line for each kind of key: the latest place, and how many there are. */
function seenKeys(keys, end) {
  const byName = new Map();
  for (const key of keys) byName.set(key.name, [...(byName.get(key.name) ?? []), key]);
  return [...byName].map(([name, same]) => {
    const [latest] = same.sort((a, b) => (a.day < b.day ? 1 : -1));
    return `${seenKey(latest)}${same.length > 1 ? ` and ${same.length - 1} more place${same.length > 2 ? 's' : ''}` : ''}. ${end(name, latest)}`;
  }).sort();
}
const PROVIDERS = [
  [/GitHub/i, 'https://github.com/settings/tokens'],
  [/GitLab/i, 'GitLab: Preferences, Access tokens'],
  [/Telegram/i, 'Telegram: @BotFather, /mybots'],
  [/PostHog/i, 'PostHog: Settings, Personal API keys'],
  [/AWS/i, 'AWS: IAM, Users, Security credentials'],
  [/^GOOGLE|Google/, 'https://console.cloud.google.com: APIs and services, Credentials'],
  [/Stripe/i, 'https://dashboard.stripe.com/apikeys'],
  [/Anthropic/i, 'https://platform.claude.com: API keys'],
  [/OpenAI/i, 'https://platform.openai.com/api-keys'],
  [/OpenRouter/i, 'https://openrouter.ai/keys'],
  [/Slack/i, 'https://api.slack.com/apps'],
  [/npm/i, 'https://npmjs.com: Access tokens'],
  [/SendGrid/i, 'SendGrid: Settings, API keys'],
  [/Resend/i, 'https://resend.com/api-keys'],
];
const whereToSwitchOff = (uses) => (name, { folder }) => {
  const place = PROVIDERS.find(([known]) => known.test(name))?.[1];
  if (place) return `Switch it off at ${place}`;
  const files = Object.hasOwn(uses, name) ? uses[name] : [];
  if (files.length > 0) return `This project uses that name in ${files.slice(0, 2).join(', ')}. If production still has this value, give it a new one`;
  return `No program of this project uses that name. Only if ${folder ?? 'another project'} still runs with it, give it a new value there; more is not known`;
};

/** What a local key is for, so that the owner can tell whether it is needed here at all. */
function usesOf(facts, names) {
  let uses;
  try {
    uses = facts.mentions.uses;
  } catch {
    return [];
  }
  return names.filter((name) => uses[name]).map((name) => {
    const files = uses[name];
    if (files.length === 0) return `${name}  no program here was seen to use it. A name can be put together in the code, so ask who set it before the line goes`;
    return `${name}  used by ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;
  });
}

/** The runs of this machine, or none when workflows broke: the other findings must still be shown. */
function ownRuns(facts) {
  try {
    return facts.pipeline.runs.filter((run) => run.ofThisMachine);
  } catch {
    return [];
  }
}

/** The filled keys of the project that lie only in files that git ignores and never held. */
function localKeys(facts) {
  let files;
  try {
    files = facts.localKeyFiles;
  } catch {
    return [];
  }
  return facts.project.keys.filter((key) => files.has(key.file));
}

function scope({ project }) {
  const { tooLarge, unreadable, truncated } = project.notes;
  if (truncated) return 'the project has too many files, some were not read';
  const names = project.notes.left.slice(0, 3).join(', ');
  const left = [tooLarge && `${tooLarge} too large${names ? ` (${names}${tooLarge > 3 ? ' and more' : ''})` : ''}`, unreadable && `${unreadable} unreadable`].filter(Boolean);
  return left.length > 0 ? `files left out: ${left.join(', ')}` : null;
}

/** A clean result is worth only as much as was read. */
const real = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};
const HERE = real(fileURLToPath(new URL('../..', import.meta.url)));
/** The installed copy that this very scan runs from. Whoever runs it has trusted it already, and asking about it after each of its updates only repeats the question. */
// A session that began before an update still runs the older copy, which lies next to the installed one.
const isThisAudit = (copy) => {
  const path = copy?.path && real(copy.path);
  return Boolean(path && HERE && (path === HERE || (dirname(path) === dirname(HERE) && /[\\/]\.claude[\\/]plugins[\\/]cache[\\/]/.test(HERE))));
};

function clean(facts, note) {
  if (facts.claude.broken.length > 0) return unknown(`Could not read ${facts.claude.broken.join(', ')}.`);
  return facts.machine ? pass(note) : unknown(`Nothing in the project's own files. ${NEEDS_MACHINE}`);
}

// The owner's file for one project wins over the shared one, and both win over the personal one
// (code.claude.com/docs/en/settings, 2026-12-24).
const WEAKEST_FIRST = ['~/.claude/settings.json', '.claude/settings.json', '.claude/settings.local.json'];
const effectiveSandbox = (settings) => Object.assign({}, ...WEAKEST_FIRST.map((label) => settings.find((s) => s.label === label)?.sandbox ?? {}));

export const security = [
  {
    id: 'SEC-01',
    level: 1,
    title: 'No filled keys in the project',
    why: 'An agent, and every script it starts, can read any file in the project.',
    next: 'Replace the key at its provider, then remove it here. Keep only test values in the project.',
    run(facts) {
      let git = null;
      try {
        git = facts.git;
      } catch {
        // Keys found in the files must be shown even when git does not answer.
      }
      // A key in a file that git ignores and never held cannot leave through git. An agent can still read it, and
      // that is weighed at level 2 by SEC-17 (owner's decision, 2026-12-28: a local dev key must not hold level 1).
      const local = localKeys(facts);
      const keys = [...facts.project.keys.filter((key) => !local.includes(key)), ...(git?.configKeys ?? [])];
      const copied = [...new Set(keys.filter((key) => COPIED_PROGRAM.test(key.file)).map((key) => key.file))].map((file) => `${file}  is a copy of somebody else’s program: the key may be its author’s and known to everybody. You cannot replace such a key; take the copy out of the project if nobody needs it`);
      if (keys.length > 0) return withDetail(fail(keys.map((key) => `${at(key)}  ${key.name}`), scope(facts)), [...usesOf(facts, [...new Set(keys.map((key) => key.name))]), ...copied]);
      if (!git) return unknown('Nothing in the files, but the settings of git could not be read.');
      if (scope(facts)) return unknown(`Nothing in what was read, but ${scope(facts)}.`);
      return local.length > 0 ? withDetail(pass(`${local.length} filled key${local.length === 1 ? ' lies' : 's lie'} only in local files that git ignores and never held: SEC-17 weighs them`), [...local.map((key) => `${at(key)}  ${key.name}`), ...usesOf(facts, [...new Set(local.map((key) => key.name))])]) : pass();
    },
  },
  {
    id: 'SEC-02',
    level: 1,
    title: 'No env file with keys in git, now or before',
    why: 'Deleting a file does not take it out of the history: everyone with a copy still has the key.',
    next: 'Replace the key at its provider first. Only then consider rewriting the history.',
    run({ git }) {
      if (!git.repository) return none('not a git repository');
      if (git.keys.length > 0) return fail(git.keys.map((key) => `${key.file}  ${key.name}${key.stillTracked ? '' : ' (only in the history)'}`));
      if (git.shallow) return unknown('This is a shallow copy, the older history is missing. Run in a full clone.');
      return git.incomplete ? unknown('Too many versions of env files, the older ones were not read.') : pass();
    },
  },
  {
    id: 'SEC-03',
    level: 1,
    title: 'No SSH key that a script can use by itself',
    why: 'A key without a passphrase, or one already loaded in the ssh agent, opens its server for any program.',
    next: 'Find out what each key opens. Move the important ones into hardware (Touch ID, a security key).',
    run(facts) {
      const { machine } = facts;
      if (!machine) return unknown(NEEDS_MACHINE);
      const found = machine.sshKeys.filter((key) => key.protection === 'none').map((key) => `${key.name}  no passphrase`);
      if (machine.agentKeys > 0) found.push(`ssh agent  ${machine.agentKeys} key(s) loaded`);
      let keyUses = {};
      try {
        keyUses = facts.mentions.keyUses;
      } catch {
        // The keys matter more than who uses them.
      }
      const used = machine.sshKeys.filter((key) => key.protection === 'none' && keyUses[key.name]?.length > 0).map((key) => `${key.name}  used by ${keyUses[key.name].slice(0, 3).join(', ')}`);
      if (found.length > 0) return withDetail(fail(found, 'What a key opens is decided on the server and cannot be seen here.'), used);
      return machine.agentKeys === null ? unknown('The ssh agent did not answer.') : pass();
    },
  },
  {
    id: 'SEC-04',
    level: 1,
    title: 'No GitHub access on this machine can change this repository',
    why: 'Whoever can write to the repository can change the code that gets deployed, and the deploy itself.',
    next: 'Give the agent a fine-grained token that reads one repository. Push with a key of your own.',
    run({ github, repository }) {
      if (!github) return unknown('Run again with --machine --github to ask the gh program about its access.');
      const writes = /^(?:repo|public_repo|workflow|delete_repo|admin:.*|write:.*)$/;
      const wide = github.accounts.map((account) => ({ ...account, scopes: (account.scopes ?? []).filter((name) => writes.test(name)), silent: account.scopes === null }));
      // A sign-in that GitHub shows no such repository cannot write to it. This is known only of the one that asked.
      const blind = (account) => github.sees === false && account.name === github.active;
      const closed = (account) => account.access === 'none' || account.access === 'read' || blind(account) || account.writes === false;
      const why = github.sees === false && github.active ? `: GitHub was asked as ${github.active}, and that sign-in does not see ${repository}` : '';
      const describe = ({ name, scopes, access }) => `gh, account ${name}  ${scopes.join(', ')}${access ? `; its role in ${repository}: ${access}` : `; whether it can write to this repository is not known${why}`}`;
      const canWrite = ({ access }) => access === 'write' || access === 'admin';
      const open = wide.filter((account) => account.scopes.length > 0 && !closed(account));
      // What --try-write learned of a token that names no rights: GitHub let its empty request to write through, or refused it.
      const TRIED = 'GitHub was asked to write nothing with it';
      const environment = github.tokenInEnvironment.map((name) => ({ name, writes: github.environmentWrites?.get(name) ?? null }));
      const found = [
        ...open.filter(canWrite).map(describe),
        ...wide.filter((account) => account.silent && account.writes === true).map((account) => `gh, account ${account.name}  its token can write to ${repository}: ${TRIED}, and was not refused`),
        ...environment.filter((token) => token.writes === true).map((token) => `${token.name}  can write to ${repository}: ${TRIED}, and was not refused`),
      ];
      // A wide token whose account may have no part in this repository proves nothing yet.
      const unsure = open.filter((account) => !canWrite(account)).map(describe);
      const elsewhere = [
        ...wide.filter((account) => account.scopes.length > 0 && closed(account)).map((account) => `gh, account ${account.name}  cannot write to ${repository}, but it can to its other repositories`),
        ...wide.filter((account) => account.silent && blind(account)).map((account) => `gh, account ${account.name}  its token does not reach ${repository}: GitHub shows it no such repository`),
        ...wide.filter((account) => account.silent && !blind(account) && account.writes === false).map((account) => `gh, account ${account.name}  its token cannot write to ${repository}: ${TRIED}, and refused`),
        ...environment.filter((token) => token.writes === false).map((token) => `${token.name}  cannot write to ${repository}: ${TRIED}, and refused`),
      ];
      const silent = [...wide.filter((account) => account.silent && !closed(account) && account.writes !== true).map((account) => `gh, account ${account.name}`), ...environment.filter((token) => token.writes === null).map((token) => token.name)];
      if (found.length > 0) return withDetail(fail(found), [...elsewhere, ...silent.map((text) => `${text}  a fine-grained token does not tell what it may do`)]);
      if (unsure.length > 0) return withDetail(question(`A token with these rights writes wherever its account may. Whether the account has a part in this repository was not told.${repository ? ` Look at https://github.com/${repository}/settings/access: an account that is not listed there and does not own the repository cannot write to it.` : ''}`, [...unsure, ...silent]), elsewhere);
      if (silent.length > 0) return withDetail(question('A fine-grained token does not tell what it may do.', silent), elsewhere);
      return withDetail(pass(github.installed ? null : 'the gh program is not installed'), elsewhere);
    },
  },
  {
    id: 'SEC-05',
    level: 1,
    title: 'Allow rules are narrow, and the settings hold no secrets',
    why: 'Allowing a program that runs other programs allows everything, without a question.',
    next: 'Allow single commands, like `npm run test`, and take the values out.',
    run(facts) {
      const found = facts.claude.settings.flatMap((s) => [
        ...s.broadRules.map((rule) => `${inSettings(s, rule.line)}  allows ${rule.program}`),
        ...s.secretRules.map((rule) => `${inSettings(s, rule.line)}  holds ${rule.kind}`),
        ...s.secretEnv.map((name) => `${s.label}  env ${name}`),
      ]);
      return found.length > 0 ? fail(found) : clean(facts);
    },
  },
  {
    id: 'SEC-06',
    level: 1,
    title: 'No tunnel on the port of a local database',
    why: 'With the local database off, a command meant for it reaches the server at the other end.',
    next: 'Give the tunnel a port of its own and open it on purpose, not at every login.',
    run({ machine }) {
      if (!machine) return unknown(NEEDS_MACHINE);
      return machine.forwards.length > 0
        ? fail(machine.forwards.map((f) => `~/.ssh/config:${f.line}  port ${f.port}, the default of ${f.database}`))
        : pass('tunnels opened by hand are not visible here');
    },
  },
  {
    id: 'SEC-07',
    level: 1,
    title: 'No unneeded GitHub App can write to the repository',
    why: 'An app with write access is another way to production, and no program on this machine can see it.',
    next: 'Open https://github.com/settings/installations and take this repository out of every app that does not need it.',
    run({ repository }) {
      return yours('Which apps may write is shown only on the website of GitHub: no token on this machine is told.', repository ? [repository] : [], `1. Open ${repository ? `https://github.com/${repository}/settings/installations` : 'https://github.com/settings/installations'} : it lists the apps that reach this repository. 2. Press "Configure" next to each: under "Permissions", "Read and write access to code" means that the app can change code. 3. Take the repository away from an app that writes and that you do not need.`);
    },
  },
  {
    id: 'SEC-08',
    level: 2,
    title: 'There is a second way into the server',
    why: 'Without one, a leaked key cannot be removed calmly: removing it could lock you out.',
    next: 'Try the web console of your hosting once, before you need it.',
    run(facts) {
      const { machine } = facts;
      const { servers, hosting } = facts.mentions;
      const found = servers.map(({ name, file }) => `server ${name}, named in ${file}`);
      // No server and no hosting with servers in the project: there is nothing to be locked out of. The SSH keys of
      // this machine then belong to other projects, and naming them here would only mislead.
      if (servers.length === 0 && !hosting) return none('the project names no server and no hosting with a console, so there is no way in to lose');
      // A key that the owner's SSH settings give to another server is not a way into this one.
      const hosts = machine?.hostKeys ?? [];
      const named = new Set(servers.map(({ name }) => name));
      const ofServer = (key) => hosts.filter((host) => host.key === key && named.has(host.name)).map((host) => host.name);
      const ofOthers = (key) => named.size > 0 && ofServer(key).length === 0 && hosts.some((host) => host.key === key);
      const shown = (machine?.sshKeys ?? []).filter((key) => !ofOthers(key.name));
      // The question gets how many keys there are and what they share. Their names are detail, for the report.
      const kinds = [...new Set(shown.map((key) => PROTECTION[key.protection]))];
      const note = [
        servers.length === 0 && 'The project names no server.',
        shown.length > 0 && `SSH keys on this machine: ${shown.length}${kinds.length === 1 ? `, ${shown.length === 1 ? 'it is' : 'each'} ${kinds[0]}` : ''}.`,
        hosting ? `The project speaks of ${hosting.name}. The way in without a key: ${hosting.console}.` : 'A way in that needs none of these keys cannot be seen from here.',
      ].filter(Boolean).join(' ');
      const keys = shown.map((key) => `${key.name}  ${PROTECTION[key.protection]}${ofServer(key.name).length > 0 ? `, the key of ${ofServer(key.name).map(safeLabel).join(' and ')} in ~/.ssh/config` : ''}`);
      return withDetail(yours(note, found, 'Get in once without any key of this computer: open the server on the website of your hosting and use its web console.'), keys);
    },
  },
  {
    id: 'SEC-09',
    level: 1,
    title: 'Local keys were never production keys',
    why: 'A production key that lay in a local file may have been copied. Deleting the file does not undo that.',
    next: 'Put test values into the local env files (see SEC-01). If production had the same value, give production a new one.',
    run(facts) {
      const { project, pipeline } = facts;
      const names = [...new Set(project.keys.filter((key) => isEnvFile(key.file)).map((key) => key.name))].sort();
      if (names.length === 0) return none('the local env files hold no filled keys now');
      const shared = names.filter((name) => pipeline.secretNames.includes(name));
      if (shared.length > 0) return withDetail(yours(`Production gets keys of the same names. ${ENDS_WITH_SEC_01}`, shared, OWN_KEYS), usesOf(facts, shared));
      // A list of what production needs, kept in the project, names its keys as well as a workflow does.
      const { file, names: listed } = pipeline.productionEnv;
      const written = names.filter((name) => listed.includes(name));
      if (written.length > 0) return withDetail(yours(`${file} lists keys of the same names for production. ${ENDS_WITH_SEC_01}`, written, OWN_KEYS), usesOf(facts, written));
      // Only a deploy that takes its keys from GitHub tells which ones production gets.
      if (pipeline.deploys.length === 0 || pipeline.secretNames.length === 0) return yours(ENDS_WITH_SEC_01, names, OWN_KEYS);
      if (!pipeline.secretNames.some((name) => !REACHES_SERVER.test(name))) return yours(`The deploy takes from GitHub only what opens the server. The keys of production are kept there and cannot be seen from here. ${ENDS_WITH_SEC_01}`, names, OWN_KEYS);
      return pass('the deploy gives production no key of these names');
    },
  },
  {
    id: 'SEC-10',
    level: 2,
    title: 'No agent works on administrator pages in your browser',
    why: 'The browser can do whatever you can: change secrets, access and payments.',
    next: 'Give the agent a browser profile of its own, without those sign-ins.',
    run({ machine }) {
      if (!machine) return unknown(NEEDS_MACHINE);
      const { sessions } = machine.traces;
      if (sessions.admin > 0) return withDetail(fail(['an agent opened administrator pages in your own Chrome']), [`${ofSessions(sessions.admin, sessions)}: ${sessions.adminPages.join(', ')}`]);
      if (sessions.total >= LATEST) return pass(`no known administrator page was opened in the last ${sessions.total} sessions of this project`);
      return question('There are too few session logs to see it.');
    },
  },
  {
    id: 'SEC-11',
    level: 1,
    title: 'A guard hook refuses when it breaks',
    why: 'Claude Code runs the command when the hook that checks it crashes or times out.',
    next: 'Add "onFailure": "block" to the hook, and exit with 2 on input it cannot read.',
    run(facts) {
      const hooks = facts.claude.settings.flatMap((s) => s.hooks.map((hook) => ({ ...hook, place: inSettings(s, hook.line) })));
      const open = hooks.filter((hook) => !hook.blocksOnFailure);
      const found = open.filter((hook) => hook.guard === 'yes').map((hook) => `${hook.place}  goes on when it fails`);
      if (found.length > 0) return fail(found);
      const unclear = open.filter((hook) => hook.guard === 'unknown').map((hook) => hook.place);
      if (unclear.length > 0) return question('The script behind the hook could not be read, so it is not clear whether it guards anything.', unclear);
      return clean(facts, hooks.length === 0 ? 'there are no hooks that decide about commands' : null);
    },
  },
  {
    id: 'SEC-12',
    level: 2,
    title: 'Commands run in a sandbox that cannot be left silently',
    why: 'Text that somebody else wrote, such as a web page, a mail or an issue, can hold a command for the agent. Without a sandbox it runs on the machine itself. And by default a blocked command may be repeated outside the sandbox, and a sandbox that cannot start is skipped.',
    next: 'Set sandbox.enabled to true, sandbox.allowUnsandboxedCommands to false and sandbox.failIfUnavailable to true. Or let agents work only in a container.',
    run(facts) {
      if (!facts.machine) return unknown(NEEDS_MACHINE);
      if (facts.claude.broken.length > 0) return unknown(`Could not read ${facts.claude.broken.join(', ')}.`);
      const sandbox = effectiveSandbox(facts.claude.settings);
      if (sandbox.enabled !== true) {
        // Nobody is asked whether agents read foreign text: an answer is not proof. And a sandbox that is off is no
        // failure by itself (owner's decision, 2026-12-28): it fails only where sessions are seen to read such text.
        const { container, traces } = facts.machine;
        if (container) return pass('the sandbox is off, but this scan runs inside a container');
        if (traces.sessions.foreign > 0) return withDetail(fail(['the sandbox is off', 'sessions on this machine read text from outside']), [`${ofSessions(traces.sessions.foreign, traces.sessions)}: ${traces.sessions.kinds.join(', ')}`, 'If your agents work only in a container, run this audit there: it judges the machine that it runs on']);
        if (traces.sessions.total === 0) return unknown('The sandbox is off, and there are no session logs to show whether agents read text from outside.');
        return none(`the sandbox is off, and the last ${traces.sessions.total} session${traces.sessions.total === 1 ? '' : 's'} read no text from outside`);
      }
      const found = [];
      if (sandbox.allowUnsandboxedCommands !== false) found.push('sandbox.allowUnsandboxedCommands  is not false');
      if (sandbox.failIfUnavailable !== true) found.push('sandbox.failIfUnavailable  is not true');
      return found.length > 0 ? fail(found) : pass();
    },
  },
  {
    id: 'SEC-13',
    level: 1,
    title: 'No keys lie elsewhere within reach',
    why: 'An agent runs as you: it can read every file you can, whichever project the key belongs to.',
    next: 'Move keys into a password manager or sign-ins that expire. Replace those that were ever printed.',
    run(facts) {
      const { machine } = facts;
      if (!machine) return unknown(NEEDS_MACHINE);
      let uses = {};
      try {
        uses = facts.mentions.uses;
      } catch {
        // The keys matter more than who uses them.
      }
      const seen = machine.traces.seen.map((key) => ({ ...key, state: facts.tried.get(triedCode(key)) }));
      // What a session log holds never holds a level (owner's decision, 2026-12-28): such a log keeps all that an agent
      // read and printed, pictures included, and twice in one day it held security at 0 for nothing. It is named.
      const inLogs = seen.filter((key) => key.fromLog);
      const typed = seen.filter((key) => !key.fromLog);
      const live = typed.filter((key) => key.state === 'works');
      const left = typed.filter((key) => key.state !== 'works' && key.state !== 'dead');
      const looks = [...new Set(inLogs.filter((key) => key.sure).map((key) => key.name))].sort();
      const faint = [...new Set(inLogs.filter((key) => !key.sure).map((key) => key.name))].sort().filter((name) => !looks.includes(name));
      const few = (list) => `${list.slice(0, 6).join(', ')}${list.length > 6 ? ' and more' : ''}`;
      const what = `The session logs of this project ${[looks.length > 0 && `show ${few(looks)}`, faint.length > 0 && `name ${few(faint)} with a value that is in no env file of the project now`].filter(Boolean).join(', and ')}`;
      const alike = inLogs.length > 0 ? `Worth a look, and holding no level: t${what.slice(1)}. A log keeps all that an agent read and printed` : null;
      const days = new Map();
      for (const { name, day } of inLogs) if (day > (days.get(name) ?? '')) days.set(name, day);
      const look = alike && {
        what,
        seen: [...days].sort().slice(0, 6).map(([name, day]) => `${name}  last seen on ${day}`),
        step: 'Think where a key of this name is in use, production first. If the value in the log may be the one in use there, give it a new value there: for a sign-in secret this signs every user out. If it was a test value or was replaced since, there is nothing to do.',
      };
      const names = (keys) => [...new Set(keys.map((key) => `${key.file}  ${key.name}`))].sort();
      const detail = [
        ...seenKeys(left, whereToSwitchOff(uses)),
        ...seenKeys(typed.filter((key) => key.state === 'dead'), () => 'Tried: it no longer works'),
        ...(alike ? [alike] : []),
      ];
      const canTry = left.filter((key) => key.state === undefined && TRYABLE.includes(key.name)).map(seenKey).sort();
      const found = [...machine.credentialFiles.map((file) => `${file}  saved sign-in`), ...machine.profileKeys.map((key) => `${at(key)}  ${key.name}`), ...names(live).map((text) => `${text}: tried, it still works`)];
      if (found.length > 0) return { ...withDetail(fail(found, left.length > 0 ? 'There are more keys in histories and logs. They may already be switched off.' : alike), detail), canTry };
      if (left.length > 0) return { ...withDetail(question('These look like keys. Whether they still work is not known.', names(left)), detail), canTry };
      return machine.traces.unread > 0 ? unknown(`${machine.traces.unread} history file(s) could not be read.`) : { ...pass(alike ?? (typed.length > 0 ? 'the keys in histories were tried, and none works' : null)), look };
    },
  },
  {
    id: 'SEC-14',
    level: 1,
    title: 'No keys in the settings of MCP servers',
    why: 'These files are plain text, and the project one is usually shared.',
    next: 'Refer to an environment variable, or use a server with its own sign-in.',
    run(facts) {
      const found = facts.claude.mcp.filter((s) => s.literals.length > 0).map((s) => `${s.label}  ${s.name}: ${s.literals.join(', ')}`);
      return found.length > 0 ? fail(found) : clean(facts);
    },
  },
  {
    id: 'SEC-15',
    level: 2,
    title: 'MCP servers have fixed versions and are approved one by one',
    why: 'A server without a version runs whatever was published last, with your rights.',
    next: 'Write the version after the package name, and approve servers one at a time.',
    run(facts) {
      const found = [
        ...facts.claude.mcp.filter((s) => s.unpinned).map((s) => `${s.label}  ${s.name}: no fixed version`),
        ...facts.claude.settings.filter((s) => s.approvesEveryServer).map((s) => `${s.label}  approves every server of the project`),
      ];
      return found.length > 0 ? fail(found) : clean(facts);
    },
  },
  {
    id: 'SEC-16',
    level: 2,
    title: 'Plugins and skills do nothing dangerous',
    why: 'A plugin or a skill can bring hooks and programs that run on your machine.',
    next: 'Look at the named line. Remove the plugin, or report it to its author.',
    run(facts) {
      const others = (s) => s.plugins.filter((name) => !isThisAudit(facts.claude.installed.get(name)));
      const itself = [...new Set(facts.claude.settings.flatMap((s) => s.plugins))].filter((name) => isThisAudit(facts.claude.installed.get(name))).map((name) => `${name}: this audit runs from it, so it is not asked about`);
      const found = facts.claude.settings.flatMap((s) => others(s).map((name) => [`${s.label}  ${name}`, facts.claude.installed.get(name)?.version].filter(Boolean).join(' ')));
      const brings = [...new Set(facts.claude.settings.flatMap(others))].flatMap((name) => {
        const { events = [], servers = [] } = facts.claude.installed.get(name) ?? {};
        const parts = [events.length > 0 && `starts programs at ${events.join(', ')}`, servers.length > 0 && `runs the servers ${servers.join(', ')}`].filter(Boolean);
        return parts.length > 0 ? [`${name}: ${parts.join('; ')}`] : [];
      });
      if (facts.project.skills.length > 0) found.push(`.claude/skills  with programs: ${facts.project.skills.join(', ')}`);
      // The same name with other content is another plugin.
      const basis = `${facts.project.skillsState} ${[...facts.claude.installed].map(([name, { commit }]) => `${name} ${commit}`).filter((text) => found.some((line) => line.includes(text.split(' ')[0]))).sort().join(' ')}`.trim();
      return found.length > 0 ? { ...withDetail(question('The programs of these have to be read.', found), [...brings, ...itself]), basis } : clean(facts, itself[0]);
    },
  },
  {
    id: 'SEC-17',
    level: 2,
    title: 'Foreign text and keys never meet in one session',
    why: 'A web page, a letter or an issue can hold instructions for the agent. Next to keys, they become dangerous.',
    next: 'Read foreign text in a session that reaches no keys and no production.',
    run(facts) {
      const { machine, project } = facts;
      if (!machine) return unknown(NEEDS_MACHINE);
      const { sessions } = machine.traces;
      const reach = [
        project.keys.length > 0 && 'keys in the project',
        machine.credentialFiles.length > 0 && 'a saved sign-in',
        machine.profileKeys.length > 0 && 'keys in a shell profile',
        machine.sshKeys.some((key) => key.protection === 'none') && 'an SSH key without a passphrase',
      ].filter(Boolean);
      // Nobody is asked whether a session reads foreign text (owner's decision, 2026-12-28): an agent that can run a
      // command can fetch a page. So what counts is what such a session could reach, and that is seen from here.
      if (reach.length === 0) return pass('a session here finds no key within its reach');
      const read = sessions.foreign > 0;
      return withDetail(fail([read ? 'sessions read text from outside' : 'a session here can read text from outside', `the same sessions could read ${reach.join(', ')}`]), [...(read ? [`${ofSessions(sessions.foreign, sessions)}: ${sessions.kinds.join(', ')}`] : []), ...project.keys.map((key) => `${at(key)}  ${key.name}`)]);
    },
  },
  {
    id: 'SEC-18',
    level: 1,
    title: 'Permission questions are not switched off',
    why: 'In the mode "bypass permissions" Claude Code runs every command at once and never asks you. One wrong or planted command then deletes, sends or deploys before you see it.',
    next: 'Do not start Claude Code with --dangerously-skip-permissions and do not choose the mode "bypass permissions" on this machine: it holds keys. Use the usual mode or "auto", which stop a dangerous command. If you need the mode, use it only inside a container that holds no keys.',
    run(facts) {
      const found = [
        // From project files this mode has no effect (code.claude.com/docs/en/settings, 2026-12-24).
        ...facts.claude.settings.filter((s) => s.label.startsWith('~') && s.mode === 'bypassPermissions').map((s) => `${s.label}  is the default mode`),
        ...facts.project.bypass.map((hit) => `${at(hit)}  starts without questions`),
        ...(facts.machine?.bypassProfiles ?? []).map((hit) => `${at(hit)}  starts without questions`),
        ...ownRuns(facts).filter((run) => run.withoutQuestions).map((run) => `${at(run)}  starts by itself, without questions`),
      ];
      const sessions = facts.machine?.traces.sessions;
      const seen = sessions?.withoutQuestions > 0 && !facts.machine.container;
      if (seen) found.push('the session logs of this project  sessions ran in the mode "bypass permissions", where no command waits for your yes');
      const elsewhere = ownRuns(facts).some((run) => run.withoutQuestions) ? [OF_THE_MACHINE] : [];
      if (found.length > 0) return withDetail(fail(found), [...(seen ? [`${ofSessions(sessions.withoutQuestions, sessions)}${when(sessions.withoutQuestionsLast)}`] : []), ...elsewhere]);
      // That the warning of this mode was accepted once is a trace of the past, not a habit: the logs show the habit.
      const accepted = facts.claude.settings.filter((s) => s.bypassAccepted).map((s) => `${s.label}  the warning of this mode was accepted once: that alone starts nothing`);
      const back = sessions?.switchedBack > 0 ? `; ${sessions.switchedBack} of them ran in it earlier and was switched to another mode since` : '';
      const result = clean(facts, sessions?.total > 0 && !facts.machine.container ? `none of the last ${sessions.total} session${sessions.total === 1 ? '' : 's'} of this project ${back ? 'is in the mode without questions now' : 'ran without questions'}${back}` : undefined);
      return result.status === 'pass' ? withDetail(result, accepted) : result;
    },
  },
  {
    id: 'SEC-19',
    level: 2,
    title: 'Dependencies run no unreviewed install scripts',
    why: 'Such a script runs on your machine during installation, before anybody looked at it.',
    next: 'List the packages that may do so: allowScripts for npm, allowBuilds for pnpm.',
    run({ project }) {
      if (project.installs.length === 0) return none('no JavaScript lockfile');
      // Tools that half of all projects install, and whose script only fetches their own program. A new name is the
      // signal here; these are named in a note. A stolen release of one of them is not seen by this check at all.
      const known = project.installs.filter((i) => i.status === 'open').flatMap((i) => i.packages.filter((name) => WIDELY_USED.has(name)));
      const open = project.installs.filter((i) => i.status === 'open').map((i) => ({ ...i, packages: i.packages.filter((name) => !WIDELY_USED.has(name)) })).filter((i) => i.packages.length > 0);
      const usual = known.length > 0 ? [`install scripts of widely used tools are not counted: ${[...new Set(known)].sort().join(', ')}`] : [];
      if (open.length === 0 && known.length > 0 && !project.installs.some((i) => i.status === 'unknown')) return withDetail(pass('only widely used tools run a script at installation'), usual);
      if (open.length > 0) return withDetail(fail(open.map((i) => `${i.lockfile}  ${i.packages.slice(0, 8).join(', ')}${i.packages.length > 8 ? ` and ${i.packages.length - 8} more` : ''}`)), usual);
      const unclear = project.installs.filter((i) => i.status === 'unknown').map((i) => i.lockfile);
      return unclear.length > 0 ? unknown('The version of the package manager is not fixed, so its rule is not known.', unclear) : pass();
    },
  },
].map((check) => ({ ...check, direction: 'security' }));
