import { safeLabel } from '../collect/secrets.js';
import { at, fail, none, pass, question, unknown, withDetail, yours } from './results.js';
import { OF_THE_MACHINE } from './security.js';

/** Only GitHub knows whether the plan is in the way: it is named when GitHub said so, and never for a public repository. */
const withPlan = (facts, found) => ({ ...fail(found), nextToo: facts.protection.some((b) => b.noPlan) ? 'This repository is private, and GitHub answered that its plan has no protection for it: a paid plan is needed.' : undefined });

const HOSTING = [[/^wrangler\./, 'Cloudflare'], [/^vercel\.json$/, 'Vercel'], [/^netlify\.toml$/, 'Netlify']];
const NEEDS_GITHUB = 'Run again with --machine --github to ask GitHub.';
const ONLY_ACTIONS = 'Only GitHub Actions is read by this version.';
const NAMES = { types: 'types', lint: 'linter', tests: 'tests' };

/** Nothing may be called clean when a workflow could not be read. */
function unread({ pipeline }) {
  if (pipeline.broken.length > 0) return unknown('Could not read these files.', pipeline.broken);
  if (pipeline.truncated) return unknown('The project has too many files, some were not read.');
  return null;
}

/** Why GitHub gave no answer, when that is known: the owner cannot guess which sign-in was used. */
function unanswered(facts) {
  let github = null;
  let repository = null;
  try {
    ({ github, repository } = facts);
  } catch {
    // Without them the plain sentence has to do.
  }
  if (github && !github.installed) return 'The gh program is not installed, so GitHub could not be asked. Install it and sign in with an account that reads this repository, then run again.';
  if (github?.sees === false && github.active && repository) {
    const onGitHub = github.accounts.filter((account) => account.host === 'github.com');
    const others = onGitHub.filter((account) => account.name !== github.active).map((account) => `gh auth switch --user ${safeLabel(account.name)}`);
    // A token that names no scopes is a fine-grained one, and it reaches only the repositories chosen for it.
    const narrow = onGitHub.find((account) => account.name === github.active)?.scopes === null;
    const ways = [
      narrow && `Its token names no rights of its own, as a fine-grained token does, and such a token is shown only the repositories chosen for it, even those of its own account: add ${repository} to it at https://github.com/settings/personal-access-tokens`,
      others.length > 0 ? `${narrow ? 'Or switch' : 'Switch'} to an account that reads it: ${others.join(' or ')}` : `${narrow ? 'Or sign' : 'Sign'} in with an account that reads it: gh auth login`,
    ].filter(Boolean);
    return `GitHub was asked as ${safeLabel(github.active)}, the account that gh uses now, and that sign-in is shown no repository ${repository}. ${ways.join('. ')}. Then run again.`;
  }
  return 'GitHub did not answer. Does the signed-in account see this repository?';
}

function withGuards(settings) {
  return (settings ?? []).filter((s) => s.deny.length > 0 || s.sandbox?.enabled === true || s.hooks.some((hook) => hook.guard === 'yes'));
}

const pipeline = [
  {
    id: 'PIPE-01',
    level: 1,
    title: 'The deploy waits for its own checks',
    why: 'A check on the laptop can be skipped. Then a mistake goes straight to the users.',
    next: 'Run types, linter and tests in the workflow and let the deploy job need them.',
    run(facts) {
      const { deploys, typed, otherCi } = facts.pipeline;
      const wanted = typed ? ['types', 'lint', 'tests'] : ['lint', 'tests'];
      const judged = deploys.map((d) => ({ ...d, missing: wanted.filter((kind) => !d.kinds.has(kind)) }));
      const bad = judged.filter((d) => d.missing.length > 0);
      const text = (d) => `${at(d)}  job ${d.name}: ${d.evenIfRed ? 'starts although the checks are red' : `does not wait for ${d.missing.map((kind) => NAMES[kind]).join(', ')}`}`;
      const sure = bad.filter((d) => !d.opaque);
      // Seen on GitHub: the hosting service built a commit on which a check was red. It deploys without waiting.
      // The latest commits tell a habit from one bad day; without them only the newest commit is known.
      const builds = facts.hostingBuilds ?? [];
      const habit = builds.filter((b) => b.history?.onRed.length > 0);
      const once = builds.filter((b) => !b.history && b.red.length > 0);
      const hosted = [
        ...habit.map((b) => `${b.service} builds ${b.branch}  also when a check ended red`),
        ...once.map((b) => `${b.service} built commit ${b.commit} of ${b.branch}  although ${b.red.length === 1 ? 'the check' : 'the checks'} ${b.red.join(', ')} ended red`),
      ];
      const counted = habit.map((b) => `${b.service}: ${b.history.onRed.length} of the last ${b.history.built} commits that it built had a red check, the latest is ${b.history.onRed[0].commit} (${b.history.onRed[0].red.join(', ')})`);
      if (sure.length + hosted.length > 0) return withDetail(fail([...sure.map(text), ...hosted]), hosted.length > 0 ? [...counted, 'A hosting service that builds on every push does not wait for GitHub Actions. Let it deploy only a branch that checks protect, or deploy from the workflow after the checks.'] : []);
      const waited = builds.filter((b) => b.history?.built > 1 && b.history.onRed.length === 0).map((b) => `${b.service}: none of the last ${b.history.built} commits that it built had a red check; that it would wait for one is not proven by this`);
      if (bad.length > 0) return question('These run commands this tool cannot look into. Do they include all the checks?', bad.map(text));
      if (deploys.length > 0) return unread(facts) ?? pass('it is seen that they run, not what they cover');
      return unread(facts) ?? (otherCi.length > 0 ? question(ONLY_ACTIONS, otherCi) : withDetail(none('no deploy found in GitHub Actions'), waited));
    },
  },
  {
    id: 'PIPE-02',
    level: 1,
    title: 'One command installs the project with exact versions',
    why: 'Without a lockfile an agent and the server may run different code, and a bad new release arrives by itself.',
    next: 'Keep one lockfile in git and install with npm ci, or the same mode of another manager.',
    run(facts) {
      const { found, manifests, others } = facts.pipeline.installs;
      if (found.length > 0) return fail(found.map((f) => `${at(f)}  ${f.what}`));
      const left = unread(facts);
      if (left) return left;
      if (others.length > 0) return question('Only JavaScript projects are read by this version. Are the versions exact here?', others);
      return manifests > 0 ? pass() : none('nothing to install was found');
    },
  },
  {
    id: 'PIPE-03',
    level: 2,
    title: 'The branch that deploys is protected',
    why: 'Whoever can push to this branch changes the product, an agent with your access included.',
    next: 'Require a pull request or passed checks for the branch.',
    run(facts) {
      const { pushed } = facts.pipeline;
      if (pushed.length === 0) return unread(facts) ?? none('no push starts a deploy in GitHub Actions');
      if (!facts.looked.github) return unknown(`A push starts a deploy. ${NEEDS_GITHUB}`, pushed);
      if (!facts.protection) return unknown(`How the branch is protected is not known. ${unanswered(facts)}`, pushed);
      const open = facts.protection.filter((b) => b.strength === 'none');
      if (open.length > 0) return withPlan(facts, open.map((b) => `${safeLabel(b.name)}  a push deploys, and nothing protects the branch${b.noPlan ? ' (this plan has no protection for a private repository)' : ''}`));
      const some = facts.protection.filter((b) => b.strength === 'some');
      return some.length > 0 ? question('The branch is protected. Does it demand a review or passed checks?', some.map((b) => safeLabel(b.name))) : pass();
    },
  },
  {
    id: 'PIPE-04',
    level: 2,
    title: 'Workflows give no secrets to foreign code',
    why: 'Workflows hold the keys to production. A stranger’s text, branch or changed action could read them.',
    next: 'Pass such text through env, fix actions to a commit or an actions.lock file, and set permissions.',
    run(facts) {
      const { workflows } = facts.pipeline;
      // A workflow without secrets that no stranger can start has little to give away: a note, not a failure.
      const minor = facts.pipeline.strangers.filter((s) => s.minor).map((s) => `${s.file}  sets no permissions; it holds no secret and no stranger starts it, so this is not counted`);
      const strangers = facts.pipeline.strangers.filter((s) => !s.minor);
      if (strangers.length > 0) {
        const actions = new Map();
        for (const s of strangers.filter((x) => x.action)) actions.set(s.what, [...(actions.get(s.what) ?? []), at(s)]);
        return withDetail(fail([...strangers.filter((s) => !s.action).map((s) => `${at(s)}  ${s.what}`), ...[...actions].map(([what, places]) => `${places[0]}  ${what}${places.length > 1 ? `, ${places.length} times` : ''}`)]), minor);
      }
      return unread(facts) ?? (workflows.length > 0 ? withDetail(pass('actions made by GitHub itself are trusted'), minor) : none('no workflows'));
    },
  },
  {
    id: 'PIPE-05',
    level: 2,
    title: 'The agent cannot change the checks that judge it',
    why: 'An agent that cannot make a test pass may weaken the test, the hook or the workflow in the same change.',
    next: 'Protect the branch on GitHub so that it changes only through a pull request: then no change of .github, the hooks or the test settings arrives without your own click. Where more people work, let CODEOWNERS name who reviews these files.',
    run(facts) {
      const { judges, owners } = facts.pipeline;
      if (judges.length === 0) return unread(facts) ?? none('no workflows and no git hooks');
      if (!facts.looked.github) return unknown(`Who has to approve a change of these files? ${NEEDS_GITHUB}`, judges);
      if (!facts.protection) return unknown(`How the branch is protected is not known. ${unanswered(facts)}`, judges);
      if (facts.protection.some((b) => b.strength === 'none')) return withPlan(facts, judges.map((file) => `${file}  can be changed without anybody’s approval`));
      return owners && facts.protection.every((b) => b.ownersReview) ? pass('CODEOWNERS covers .github; whether it covers the test settings is yours to look at') : question('The branch is protected. Must a person approve a change of these files?', judges);
    },
  },
].map((check) => ({ ...check, direction: 'pipeline' }));

const delivery = [
  {
    id: 'DEL-01',
    level: 1,
    title: 'The deploy runs in CI',
    why: 'A deploy from a laptop ships whatever lies there, and the agent on that laptop holds the keys to production.',
    next: 'Move the deploy into a workflow and take its keys off the laptop.',
    run(facts) {
      const { deploys, byHand, platform, otherCi } = facts.pipeline;
      if (deploys.length > 0) return pass();
      const left = unread(facts);
      if (left) return left;
      if (otherCi.length > 0) return question(ONLY_ACTIONS, otherCi);
      // A check that a hosting service left on the newest commit shows that it builds from git: nobody is asked.
      const builds = facts.hostingBuilds ?? [];
      if (builds.length > 0) return pass(builds.map((b) => `${b.service} ${b.ended} commit ${b.commit} of ${safeLabel(b.branch)} by itself`).join(', '));
      if (platform.length > 0) return question(`A hosting service seems to deploy this. Does it deploy by itself from git?${facts.looked.github ? '' : ` ${NEEDS_GITHUB} The newest commit may show who built it.`}`, platform);
      if (byHand.length > 0) return fail(byHand.map((name) => `package.json  ${name}: deploys from the machine it is started on`));
      return question('No deploy was found. Is there anything to deploy, and from where?');
    },
  },
  {
    id: 'DEL-02',
    level: 2,
    title: 'A rollback is one command and was tried',
    why: 'After a bad deploy the old version is the fastest repair. A rollback nobody tried may fail on that day.',
    next: 'Write one command that returns the previous version, run it once, and note the date.',
    run(facts) {
      const { rollback, deploys, platform, byHand = [] } = facts.pipeline;
      const builds = facts.hostingBuilds ?? [];
      // A hosting service keeps the earlier versions itself, so a missing rollback file is no failure there.
      const hosted = platform.length > 0 || builds.length > 0;
      if (rollback.length === 0 && (deploys.length > 0 || byHand.length > 0) && !hosted) return unread(facts) ?? fail(['no workflow, script or file for a rollback']);
      const runs = [...facts.rollbackRuns];
      if (runs.length === rollback.length && runs.length > 0 && runs.every(([, day]) => day === '')) return fail(runs.map(([file]) => `${file}  never ended well after a start by hand`));
      const tried = runs.filter(([, day]) => day).map(([file, day]) => `${file}  last ended well on ${day}, started by hand`);
      // GitHub saw every rollback end well after a person started it: that is the trial, and nobody is asked.
      if (runs.length === rollback.length && runs.length > 0 && tried.length === runs.length) return pass(tried.join(', '));
      if (facts.looked?.github && runs.some(([, day]) => day === null)) tried.push(`When it was last started by hand is not known. ${unanswered(facts)}`);
      const TRY = 'Then look whether the old code works with the data as it is now, and write down the date.';
      if (rollback.length > 0) return withDetail(yours('Something here looks like a rollback. Whether it was ever tried cannot be seen from here.', rollback, `Run it once. ${TRY}`), tried);
      if (hosted) {
        const service = builds[0]?.service ?? HOSTING.find(([files]) => platform.some((file) => files.test(file)))?.[1];
        const how = { Cloudflare: 'Return to the version before once with `npx wrangler rollback` (`npx wrangler deployments list` shows them), and push again to come back to the newest.', Vercel: 'Return to the version before once with `vercel rollback`, and deploy again to come back to the newest.' }[service] ?? 'On the page of deploys of your hosting, publish the version before once, and then the newest again.';
        return yours(`${service ?? 'A hosting service'} deploys this and keeps the earlier versions. Whether going back was ever tried cannot be seen from here.`, platform, `${how} ${TRY}`);
      }
      return none('no deploy was found, so there is no version to go back to');
    },
  },
  {
    id: 'DEL-03',
    level: 2,
    title: 'A backup was restored, and the agent cannot delete it',
    why: 'A backup that was never restored is a hope. One that the agent can delete is lost together with the data.',
    next: 'Take the key to the copies off this computer: only the server needs it. Then bring the last copy back into an empty database.',
    run(facts) {
      const { backups, backupPlaces, restoreNotes, restoreTrials, production } = facts.pipeline;
      if (backups.length === 0 && production.length === 0 && facts.isolation.databases.length === 0) return none('no database found');
      const { cloudFolders = [], credentialFiles = [] } = facts.machine ?? {};
      const open = [
        ...cloudFolders.filter((name) => backupPlaces.includes(name)).map((name) => `~/.config/rclone/rclone.conf  opens "${safeLabel(name)}", where the copies go: an agent can delete them`),
        ...(backupPlaces.includes('s3') && credentialFiles.includes('~/.aws/credentials') ? ['~/.aws/credentials  may open the place where the copies go'] : []),
      ];
      if (open.length > 0) return fail(open);
      return backups.length > 0
        ? withDetail(yours('When a copy was last brought back cannot be seen from here.', backups.slice(0, 6), restoreTrials.length > 0 ? `Follow the commands at ${restoreTrials[0]}: they try the restore. First make sure that they write into a separate database and not into the one in use. Look whether the data is there, and write down the date.` : 'Bring the last copy back into an empty database once, look whether the data is there, and write down the date.'), [...restoreTrials.map((place) => `${place}  has the commands that try a restore`), ...restoreNotes.map((place) => `${place}  speaks of a restore that was tested: look there first`)])
        : yours('There is a database, and nothing here speaks of backups. Where they are and whether one was ever brought back cannot be seen from here.', production, 'Bring the last copy back into an empty database once, look whether the data is there, and write down the date.');
    },
  },
].map((check) => ({ ...check, direction: 'delivery' }));

const fleet = [
  {
    id: 'FLEET-01',
    level: 1,
    title: 'Unattended runs are limited',
    why: 'Nobody sees a run that goes in circles. Claude Code has no limit of turns unless you set one.',
    next: 'Add --max-turns or --max-budget-usd, and a time limit: timeout-minutes in a workflow, timeout in a script.',
    run(facts) {
      const { runs } = facts.pipeline;
      const bad = runs.flatMap((r) => {
        const missing = [!r.steps && 'no limit of turns or money', !r.time && 'no time limit', r.strangers && 'reads the settings and hooks of a stranger’s branch'].filter(Boolean);
        return missing.length > 0 ? [`${at(r)}  ${missing.join(', ')}`] : [];
      });
      // What GitHub and the session logs add to what the files show. Neither is asked of the owner.
      const remote = facts.remoteWorkflows ?? null;
      const ranAlone = runs.filter((r) => remote?.scheduled.has(r.file)).map((r) => `${r.file}  last ran on a schedule on ${remote.scheduled.get(r.file)}`);
      const detail = [...(runs.some((r) => r.ofThisMachine) ? [OF_THE_MACHINE] : []), ...new Set(ranAlone)];
      if (bad.length > 0) return withDetail(fail(bad), detail);
      const left = unread(facts);
      if (left) return left;
      if (remote?.missing.length > 0) return withDetail(unknown('GitHub has workflows that this folder does not hold, so they were not read. Pull, or change to the branch that has them, and scan again.', remote.missing), detail);
      const sessions = facts.machine?.traces.sessions;
      const setUp = sessions?.setUp > 0 ? [`${sessions.setUp} of the last ${sessions.total} sessions of this project set up ${sessions.setUpKinds.join(', ')}: what they started cannot be seen from here`] : [];
      // The list of scheduled tasks of the owner's Claude account, when the skill handed it over.
      const cloud = facts.cloud ?? null;
      if (cloud?.complete) {
        const tasks = cloud.here.map((task) => `scheduled task "${task.name}"${task.schedule ? `, ${task.schedule}` : ''}${task.mode ? `, mode ${task.mode}` : ''}  of your Claude account can work in this project`);
        const found = [...runs.map((r) => at(r)), ...tasks, ...setUp];
        if (tasks.length > 0) return withDetail(yours('A scheduled task of your Claude account can work in this project. A limit of its turns or money cannot be seen from here.', found, '1. Open https://claude.ai/code and press "Scheduled" in the menu on the left. 2. Open the task that is named here. 3. Look at what it is told to do and how often it runs: switch it off if you do not need it, and say in its prompt when it must stop.'), detail);
        return withDetail(pass(`${runs.length > 0 ? 'the runs that were found are limited' : 'no unattended run was found'}; of the ${cloud.on} scheduled task${cloud.on === 1 ? '' : 's'} that your Claude account has switched on, none can work in this project`), [...detail, ...runs.map((r) => at(r)), ...setUp]);
      }
      const seen = [runs.length > 0 ? 'The runs that were found are limited.' : 'No unattended run was found.', !facts.looked.machine && 'With --machine the scheduled tasks of this machine and the session logs are read too.', facts.looked.machine && !facts.looked.github && 'With --github the workflows that only GitHub has are found too.'].filter(Boolean).join(' ');
      return withDetail(yours(`${seen} What cannot be seen from here: the scheduled tasks and cloud sessions of your account, and agents on other machines.`, [...runs.map((r) => at(r)), ...setUp], '1. Open https://claude.ai/code and press "Scheduled" in the menu on the left: these tasks start an agent without you. 2. Look at "Recents" on the same page: sessions with a screen mark run in the cloud. 3. Each task that repeats needs a limit of time and of turns or money, and none may run for a project that you do not want it in.'), detail);
    },
  },
  {
    id: 'FLEET-02',
    level: 1,
    title: 'The repository holds instructions for the agent',
    why: 'An agent in the cloud or at a colleague’s knows only what is in the repository.',
    next: 'Add CLAUDE.md or AGENTS.md: how to install, test and what never to do.',
    run({ pipeline: facts }) {
      if (facts.instructions.length > 0) return pass('that the file exists, not that it is good');
      return facts.ignoredInstructions.length > 0 ? fail(facts.ignoredInstructions.map((file) => `${file}  is not in git, so nobody else gets it`)) : fail(['no CLAUDE.md, AGENTS.md or similar file']);
    },
  },
  {
    id: 'FLEET-03',
    level: 2,
    title: 'The guards also reach a cloud agent',
    why: 'A cloud session does not read ~/.claude/settings.json or settings.local.json. A guard kept there protects only this machine.',
    next: 'Move the deny rules and guard hooks into .claude/settings.json and commit it.',
    run(facts) {
      const { settings, broken } = facts.claude;
      if (broken.length > 0) return unknown(`Could not read ${broken.join(', ')}.`);
      const guarded = withGuards(settings);
      const shared = facts.pipeline.projectSettingsShared && guarded.find((s) => s.label === '.claude/settings.json');
      const personal = guarded.filter((s) => s.label !== '.claude/settings.json');
      if (!shared) return fail([...personal.map((s) => `${s.label}  has guards that only this machine knows`), '.claude/settings.json  no deny rule, guard hook or sandbox in git']);
      const extra = personal.flatMap((s) => [
        ...s.deny.filter((d) => !shared.deny.some((own) => own.rule === d.rule)).map((d) => `${at({ file: s.label, line: d.line })}  a deny rule the project does not have`),
        ...s.hooks.filter((hook) => hook.guard === 'yes').map((hook) => `${at({ file: s.label, line: hook.line })}  a guard hook`),
      ]);
      const ofProject = extra.filter((text) => !text.startsWith('~'));
      if (ofProject.length > 0) return fail(ofProject);
      if (extra.length > 0) return pass(`${extra.length} more guard(s) in your own settings are for all your projects; a cloud session has none of those`);
      if (!facts.looked.machine) return unknown('The project has guards of its own. Run again with --machine to see whether you keep more in your personal settings.');
      return pass('for cloud sessions started with one repository; with several, the settings of a project are mostly not read');
    },
  },
].map((check) => ({ ...check, direction: 'fleet' }));

export const rest = [...pipeline, ...delivery, ...fleet];
