// Every check takes facts and gives { status, found, note }. Facts hold names and places, never values.

const NEEDS_MACHINE = 'Run again with --machine to look at your own files outside the project.';
const pass = (note) => ({ status: 'pass', found: [], note });
const fail = (found, note) => ({ status: 'fail', found, note });
const unknown = (note, found = []) => ({ status: 'not checked', found, note });
const none = (note) => ({ status: 'not applicable', found: [], note });
const at = ({ file, line }) => (line ? `${file}:${line}` : file);
const inSettings = (settings, line) => at({ file: settings.label, line });
const ask = (question) => () => unknown(`Only you know: ${question}`);

function scope({ project }) {
  const { tooLarge, unreadable, truncated } = project.notes;
  if (truncated) return 'the project has too many files, some were not read';
  const left = [tooLarge && `${tooLarge} too large`, unreadable && `${unreadable} unreadable`].filter(Boolean);
  return left.length > 0 ? `files left out: ${left.join(', ')}` : null;
}

/** A clean result is worth only as much as was read. */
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
      const keys = [...facts.project.keys, ...(git?.configKeys ?? [])];
      if (keys.length > 0) return fail(keys.map((key) => `${at(key)}  ${key.name}`), scope(facts));
      if (!git) return unknown('Nothing in the files, but the settings of git could not be read.');
      return scope(facts) ? unknown(`Nothing in what was read, but ${scope(facts)}.`) : pass();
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
    run({ machine }) {
      if (!machine) return unknown(NEEDS_MACHINE);
      const found = machine.sshKeys.filter((key) => key.protection === 'none').map((key) => `${key.name}  no passphrase`);
      if (machine.agentKeys > 0) found.push(`ssh agent  ${machine.agentKeys} key(s) loaded`);
      if (found.length > 0) return fail(found, 'What a key opens cannot be seen here.');
      return machine.agentKeys === null ? unknown('The ssh agent did not answer.') : pass();
    },
  },
  {
    id: 'SEC-04',
    level: 1,
    title: 'The GitHub access on this machine only reads',
    why: 'Whoever can write to the repository can change the code that gets deployed, and the deploy itself.',
    next: 'Give the agent a fine-grained token that reads one repository. Push with a key of your own.',
    run({ github }) {
      if (!github) return unknown('Run again with --machine --github to ask the gh program about its access.');
      const writes = /^(?:repo|public_repo|workflow|delete_repo|admin:.*|write:.*)$/;
      const found = github.accounts.flatMap((account) => {
        const scopes = (account.scopes ?? []).filter((name) => writes.test(name));
        return scopes.length > 0 ? [`gh, account ${account.name}  ${scopes.join(', ')}`] : [];
      });
      if (found.length > 0) return fail(found);
      const silent = [...github.accounts.filter((a) => a.scopes === null).map((a) => `gh, account ${a.name}`), ...github.tokenInEnvironment];
      if (silent.length > 0) return unknown('A fine-grained token does not tell what it may do. Look at github.com/settings/personal-access-tokens.', silent);
      return pass(github.installed ? null : 'the gh program is not installed');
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
    next: 'Open github.com/settings/installations and take this repository out of every app that does not need it.',
    run: ask('which GitHub Apps may write to this repository, and does each still need it?'),
  },
  {
    id: 'SEC-08',
    level: 2,
    title: 'There is a second way into the server',
    why: 'Without one, a leaked key cannot be removed calmly: removing it could lock you out.',
    next: 'Try the web console of your hosting once, before you need it.',
    run: ask('if the only key is lost today, how do you get into the server, and have you tried it?'),
  },
  {
    id: 'SEC-09',
    level: 1,
    title: 'Local keys were never production keys',
    why: 'A production key that lay in a local file may have been copied. Deleting the file does not undo that.',
    next: 'Issue a new key for production and switch the old one off.',
    run: ask('was any key in the local env files, now or before, also the production one?'),
  },
  {
    id: 'SEC-10',
    level: 2,
    title: 'No agent drives a browser signed in as administrator',
    why: 'The browser can do whatever you can: change secrets, access and payments.',
    next: 'Give the agent a browser profile of its own, without those sign-ins.',
    run: ask('does an agent use a browser where you are signed in to GitHub, hosting or payments?'),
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
      if (unclear.length > 0) return unknown('The script behind the hook could not be read, so it is not clear whether it guards anything.', unclear);
      return clean(facts, hooks.length === 0 ? 'there are no hooks that decide about commands' : null);
    },
  },
  {
    id: 'SEC-12',
    level: 2,
    title: 'The sandbox cannot be left silently',
    why: 'By default a blocked command may be repeated outside the sandbox, and a sandbox that cannot start is skipped.',
    next: 'Set sandbox.allowUnsandboxedCommands to false and sandbox.failIfUnavailable to true.',
    run(facts) {
      if (!facts.machine) return unknown(NEEDS_MACHINE);
      if (facts.claude.broken.length > 0) return unknown(`Could not read ${facts.claude.broken.join(', ')}.`);
      const sandbox = effectiveSandbox(facts.claude.settings);
      if (sandbox.enabled !== true) return unknown('The sandbox is off. Do agents that read foreign text run in a container or a virtual machine?');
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
    run({ machine }) {
      if (!machine) return unknown(NEEDS_MACHINE);
      const traces = machine.traces.found.map((t) => `${t.file}  ${t.names.join(', ')}`);
      const found = [...machine.credentialFiles.map((file) => `${file}  saved sign-in`), ...machine.profileKeys.map((key) => `${at(key)}  ${key.name}`)];
      if (found.length > 0) return fail([...found, ...traces], traces.length > 0 ? 'Keys in histories and logs may already be switched off: check.' : null);
      if (traces.length > 0) return unknown('These look like keys. Are they switched off at their providers?', traces);
      return machine.traces.unread > 0 ? unknown(`${machine.traces.unread} history file(s) could not be read.`) : pass();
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
    title: 'Third-party plugins and skills were reviewed',
    why: 'A plugin or a skill can bring hooks and programs that run on your machine.',
    next: 'Open each folder, look for hooks and programs, and remove what you do not use.',
    run(facts) {
      const found = facts.claude.settings.flatMap((s) => s.plugins.map((name) => `${s.label}  ${name}`));
      if (facts.project.skills.length > 0) found.push(`.claude/skills  with programs: ${facts.project.skills.join(', ')}`);
      return found.length > 0 ? unknown('Only you know: has somebody read what these run?', found) : clean(facts);
    },
  },
  {
    id: 'SEC-17',
    level: 2,
    title: 'Foreign text and keys never meet in one session',
    why: 'A web page, a letter or an issue can hold instructions for the agent. Next to keys, they become dangerous.',
    next: 'Read foreign text in a session that reaches no keys and no production.',
    run: ask('does one session both read websites, mail or comments and reach keys or production?'),
  },
  {
    id: 'SEC-18',
    level: 1,
    title: 'Permission questions are not switched off',
    why: 'Without questions, one wrong or planted command runs at once.',
    next: 'Use this mode only in a container without keys.',
    run(facts) {
      const found = [
        // From project files this mode has no effect (code.claude.com/docs/en/settings, 2026-12-24).
        ...facts.claude.settings.filter((s) => s.label.startsWith('~') && s.mode === 'bypassPermissions').map((s) => `${s.label}  is the default mode`),
        ...facts.project.bypass.map((hit) => `${at(hit)}  starts without questions`),
        ...(facts.machine?.bypassProfiles ?? []).map((hit) => `${at(hit)}  starts without questions`),
      ];
      if (found.length > 0) return fail(found);
      const accepted = facts.claude.settings.filter((s) => s.bypassAccepted).map((s) => `${s.label}  the warning was accepted once`);
      return accepted.length > 0 ? unknown('Only you know: do you still start sessions in this mode outside a container?', accepted) : clean(facts);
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
      const open = project.installs.filter((i) => i.status === 'open');
      if (open.length > 0) return fail(open.map((i) => `${i.lockfile}  ${i.packages.slice(0, 8).join(', ')}${i.packages.length > 8 ? ` and ${i.packages.length - 8} more` : ''}`));
      const unclear = project.installs.filter((i) => i.status === 'unknown').map((i) => i.lockfile);
      return unclear.length > 0 ? unknown('The version of the package manager is not fixed, so its rule is not known.', unclear) : pass();
    },
  },
].map((check) => ({ ...check, direction: 'security' }));
