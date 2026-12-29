import { spawnSync } from 'node:child_process';
import { readdirSync, realpathSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { Commands } from './commands.js';
import { SKIPS_QUESTIONS } from './claude.js';
import { readOwn } from './files.js';
import { ownOf } from './repositories.js';
import { isSecretName, safeKeyName, safeLabel } from './secrets.js';
import { LINES, parseYaml } from './yaml.js';

const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const LOCK = '.github/workflows/actions.lock';
const OTHER_CI = /^(?:\.gitlab-ci\.yml|Jenkinsfile|azure-pipelines\.yml|bitbucket-pipelines\.yml|\.circleci\/config\.yml|\.travis\.yml|\.drone\.yml)$/;
const PLATFORM = /^(?:vercel\.json|netlify\.toml|fly\.toml|render\.yaml|railway\.(?:json|toml)|Procfile|app\.yaml|wrangler\.(?:toml|jsonc?)|firebase\.json)$/;
const COPY = /(?:^|\/)(?:tests?|__tests__|fixtures|examples?|exports?|templates?)\//;
const LOCKFILES = { 'package-lock.json': 'npm', 'npm-shrinkwrap.json': 'npm', 'pnpm-lock.yaml': 'pnpm', 'yarn.lock': 'yarn', 'bun.lock': 'bun', 'bun.lockb': 'bun' };
const INSTRUCTIONS = /^(?:(?:\.claude\/)?CLAUDE\.md|AGENTS\.md|GEMINI\.md|\.github\/copilot-instructions\.md|\.cursor\/rules\/.+|\.cursorrules)$/;

const DEPLOY_ACTION = /(?:ssh-action|scp-action|ssh-deploy|rsync|deploy|vercel-action|gh-pages)/i;
const NAMED_DEPLOY = /\bdeploy(?:ment)?\b(?!.*\b(?:check|test|preview)\b)/i;
const NAMED_RETURN = /\broll-?back\b/i;
const TAKES_CODE = /\bgit\s+(?:clone|fetch|pull|checkout)\b|\bdocker\s+(?:build|push)\b/;
// A condition with one of these runs a job although a job it needs is red.
const EVEN_IF_RED = /always\(\)|failure\(\)|!\s*cancelled\(\)/;
// Text that a stranger writes: titles, bodies, branch names, commit messages.
const STRANGERS_TEXT =
  /\$\{\{[^}]*\bgithub\.(?:head_ref|event\.(?:(?:issue|pull_request|discussion)\.(?:title|body)|(?:comment|review|review_comment)\.body|pull_request\.head\.(?:ref|label|repo\.default_branch)|pages[\w.*[\]]*\.page_name|workflow_run\.(?:head_branch|display_title)|(?:workflow_run\.)?(?:head_commit|commits[\w.*[\]]*)\.(?:message|(?:author|committer)\.(?:name|email))))\b[^}]*\}\}/;
const STRANGERS_CODE = /github\.head_ref|pull_request\.head\.|workflow_run\.head_|refs\/pull\//;
const RUNS_AGENT = /\bclaude\b(?=[^\n|;&]*\s(?:-p|--print)\b)|\bcodex\s+exec\b|\b(?:gemini|cursor-agent)\b(?=[^\n|;&]*\s-p\b)/;
const LIMITS_STEPS = /--max-turns[= ]|--max-budget-usd[= ]/;
const LIMITS_TIME = /\bg?timeout\s+(?:-\S+\s+)*\d/;

const list = (value) => (Array.isArray(value) ? value : value === null || value === undefined ? [] : [value]).map(String);
const isMap = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const eventsOf = (on) => (isMap(on) ? { ...on } : Object.fromEntries(list(on).map((name) => [name, null])));

const RESTORES = /\b(?:pg_restore(?!\s+(?:--list|-l)\b)|mongorestore|(?:psql|mysql|mariadb)\b[^|]*<|restic\s+restore|sqlite3\b.*\.restore)/;
const TRIES = /\b(?:test|try|trial|verify|check|rehears\w*|drill|practi[cs]e)\b|провер|пробн|перевір/i;

/** Sections of a document that try a restore and have the command for it, as { from, to }. A restore over the live data is none. */
function trialSections(file, text) {
  if (!/\.md$/.test(file)) return [];
  const lines = text.split('\n');
  const heads = [];
  let fenced = false;
  lines.forEach((line, i) => {
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced && /^#{1,6}\s/.test(line)) heads.push({ from: i, text: line });
  });
  return heads
    .map((head, n) => ({ ...head, to: heads[n + 1]?.from ?? lines.length }))
    .filter((head) => TRIES.test(head.text) && /restor|восстан|віднов/i.test(head.text) && lines.slice(head.from, head.to).some((line) => RESTORES.test(line)));
}

/** Where a document says that a restore was tested. Only the place: what a file says is not proof, and may be a trap. */
function restoreNotes(file, text) {
  if (!/\.(?:md|txt)$/.test(file)) return [];
  const lines = text.split('\n');
  const at = lines.findIndex((line, i) => {
    const two = `${line} ${lines[i + 1] ?? ''}`;
    return /\brestor(?:e|ed|ing)\b/i.test(line) && /\b(?:tested|validated|verified|rehearsed|compared)\b/i.test(two);
  });
  return at < 0 ? [] : [`${file}:${at + 1}`];
}

function readWorkflow(file, text) {
  const tree = parseYaml(text);
  if (!isMap(tree) || !isMap(tree.jobs)) throw new Error('not a workflow');
  const jobs = Object.entries(tree.jobs).filter(([, job]) => isMap(job)).map(([id, job]) => ({
    id,
    name: String(job.name ?? id),
    line: tree.jobs[LINES][id],
    needs: list(job.needs),
    condition: String(job.if ?? ''),
    permissions: 'permissions' in job,
    timeLimit: 'timeout-minutes' in job,
    calls: typeof job.uses === 'string' ? job.uses : null,
    mayFail: job['continue-on-error'] === true,
    steps: (Array.isArray(job.steps) ? job.steps : []).filter(isMap).map((step) => ({
      line: Math.min(...Object.values(step[LINES])),
      usesLine: step[LINES].uses,
      uses: typeof step.uses === 'string' ? step.uses : null,
      run: typeof step.run === 'string' ? step.run : '',
      input: isMap(step.with) ? { ...step.with } : {},
      mayFail: step['continue-on-error'] === true,
      condition: String(step.if ?? ''),
      dir: String(step['working-directory'] ?? job.defaults?.run?.['working-directory'] ?? tree.defaults?.run?.['working-directory'] ?? '.'),
      timeLimit: 'timeout-minutes' in step,
    })),
  }));
  return { file, name: String(tree.name ?? file), events: eventsOf(tree.on), permissions: 'permissions' in tree, secrets: /\bsecrets\s*[.[]|"secrets":"inherit"/.test(JSON.stringify(tree)), jobs };
}

const merge = (into, more) => {
  more.kinds.forEach((kind) => into.kinds.add(kind));
  into.opaque ||= more.opaque;
  into.evenIfRed ||= Boolean(more.evenIfRed);
  return into;
};
const nothing = () => ({ kinds: new Set(), opaque: false, evenIfRed: false });

/** What each deploying job waited for: { file, line, name, kinds, opaque, evenIfRed }. */
function deployments(workflows, commands) {
  const stepFacts = (step) => {
    const facts = commands.explain(step.run, 0, posix.normalize(step.dir).replace(/\/$/, ''));
    if (step.uses && DEPLOY_ACTION.test(step.uses) && !/setup|login|configure/i.test(step.uses)) facts.deploys = true;
    if (step.uses && /\/build-push-action@/.test(step.uses)) commands.image().kinds.forEach((kind) => facts.kinds.add(kind));
    if (step.mayFail) facts.kinds.clear();
    // A skipped step leaves the job green. Only a condition that widens is known to run.
    if (facts.kinds.size > 0 && step.condition !== '' && !/^(?:\$\{\{)?\s*(?:always\(\)|success\(\)|!\s*cancelled\(\))\s*(?:\}\})?$/.test(step.condition)) {
      facts.kinds.clear();
      facts.opaque = true;
    }
    return facts;
  };
  const callee = (job) => workflows.find((w) => job.calls === `./${w.file}`);
  const allOf = (job, seen = new Set()) => {
    const facts = { ...nothing(), deploys: false };
    if (seen.has(job)) return facts;
    seen.add(job);
    if (job.calls) {
      const called = callee(job);
      if (!called) facts.opaque = true;
      for (const inner of called?.jobs ?? []) {
        const more = allOf(inner, seen);
        merge(facts, more);
        facts.deploys ||= more.deploys;
      }
    }
    for (const step of job.steps) {
      const more = stepFacts(step);
      merge(facts, more);
      facts.deploys ||= more.deploys;
    }
    if (job.mayFail) facts.kinds.clear();
    return facts;
  };
  const waitedFor = (workflow, job, seen = new Set()) => {
    const facts = nothing();
    if (seen.has(job)) return facts;
    seen.add(job);
    for (const id of job.needs) {
      const needed = workflow.jobs.find((other) => other.id === id);
      if (!needed) continue;
      merge(facts, allOf(needed));
      merge(facts, waitedFor(workflow, needed, seen));
    }
    if (job.needs.length > 0 && EVEN_IF_RED.test(job.condition)) return { kinds: new Set(), opaque: /\.result\b/.test(job.condition), evenIfRed: true };
    return facts;
  };

  // A rollback that only a person starts and that takes no code brings nothing new: the release it returns to passed
  // its checks when it was deployed, and the checks of today would judge other code.
  const returnsOnly = (workflow) => {
    const events = Object.keys(workflow.events);
    return NAMED_RETURN.test(`${posix.basename(workflow.file)} ${workflow.name}`) && events.length > 0 && events.every((event) => event === 'workflow_dispatch') &&
      workflow.jobs.every((job) => !job.calls && job.steps.every((step) => !step.uses && !TAKES_CODE.test(step.run)));
  };

  return workflows.flatMap((workflow) => {
    if (returnsOnly(workflow)) return [];
    const onlyCalled = Object.keys(workflow.events).every((event) => event === 'workflow_call');
    const named = NAMED_DEPLOY.test(`${posix.basename(workflow.file)} ${workflow.name}`);
    const jobs = workflow.jobs.map((job) => ({ job, facts: allOf(job) }));
    const known = jobs.filter(({ facts }) => facts.deploys);
    const deploying = known.length > 0 ? known : jobs.filter(({ job }) => NAMED_DEPLOY.test(`${job.id} ${job.name}`) || (named && jobs.length === 1));
    if (onlyCalled) return [];
    return deploying.map(({ job }) => {
      const before = waitedFor(workflow, job);
      if (job.calls) merge(before, allOf(job));
      for (const step of job.steps) {
        const facts = stepFacts(step);
        if (facts.deploys) break;
        merge(before, facts);
      }
      const upstream = isMap(workflow.events.workflow_run) ? list(workflow.events.workflow_run.workflows) : [];
      if (upstream.length > 0) {
        if (/conclusion\s*==\s*'success'/.test(workflow.jobs.map((j) => j.condition).join('\n'))) {
          for (const other of workflows.filter((w) => upstream.includes(w.name))) for (const inner of other.jobs) merge(before, allOf(inner));
        } else before.evenIfRed = true;
      }
      return { file: workflow.file, line: job.line, name: safeLabel(job.name), ...before };
    });
  });
}

function strangers(workflows, lock) {
  return workflows.flatMap((workflow) => {
    const { file, events } = workflow;
    const found = [];
    const outside = ['pull_request_target', 'workflow_run'].find((event) => event in events);
    for (const job of workflow.jobs) {
      for (const step of job.steps) {
        const script = `${step.run}\n${/^actions\/github-script@/.test(step.uses ?? '') ? step.input.script ?? '' : ''}`;
        if (STRANGERS_TEXT.test(script)) found.push({ file, line: step.line, what: 'text written by a stranger becomes a part of a command' });
        if (outside && /^actions\/checkout@/.test(step.uses ?? '') && STRANGERS_CODE.test(`${step.input.ref} ${step.input.repository}`)) {
          found.push({ file, line: step.line, what: `${outside} takes the code of a stranger and has the secrets` });
        }
      }
      for (const [uses, line] of [...job.steps.map((s) => [s.uses, s.usesLine]), [job.calls, job.line]]) {
        // Actions of GitHub itself are not foreign code here.
        if (!uses || /^(?:\.\/|\$\/|actions\/|github\/)/.test(uses) || /@[0-9a-f]{40}$|@sha256:[0-9a-f]{64}$/.test(uses)) continue;
        if (list(lock?.workflows?.[file]).includes(uses)) continue;
        found.push({ file, line, what: `${safeLabel(uses.replace(/^docker:\/\//, ''))} is not fixed to a commit`, action: true });
      }
    }
    if (!workflow.permissions && workflow.jobs.some((job) => !job.permissions)) found.push({ file, line: null, what: 'no permissions are set, so the token gets the default ones', minor: !workflow.secrets && !outside });
    return found;
  });
}

/** Whether a task of the machine names the folder of this project: written whole, from the home folder, or through a link. */
function namesProject(root, home) {
  const real = (path) => {
    try {
      return realpathSync(path);
    } catch {
      return null;
    }
  };
  const whole = [...new Set([root, real(root)].filter(Boolean))];
  const inside = (path) => whole.some((dir) => path === dir || path.startsWith(`${dir}/`));
  const forms = whole.flatMap((path) => (path.startsWith(`${home}/`) ? [path, ...['~', '$HOME', '${HOME}'].map((start) => `${start}${path.slice(home.length)}`)] : [path]));
  const written = (text) => forms.some((form) => text.split(form).slice(1).some((rest) => !/^[\w.-]/.test(rest)));
  // A path through a link is another text for the same folder, so the folders that the task names are looked up.
  const linked = (text) =>
    (text.match(/(?:~|\$HOME|\$\{HOME\})?\/[\w./@+-]+/g) ?? []).slice(0, 500).some((word) => {
      for (let path = word.replace(/^(?:~|\$HOME|\$\{HOME\})/, home); path.length > 1; path = dirname(path)) {
        const found = real(path);
        if (found) return inside(found);
      }
      return false;
    });
  return (text) => written(text) || linked(text);
}

/** Tasks of this machine: launchd and cron. Only those that start an agent and name the folder of this project are kept. */
function ownRuns(home, root) {
  const here = namesProject(root, home);
  const sources = [];
  const folder = join(home, 'Library/LaunchAgents');
  try {
    for (const name of readdirSync(folder).filter((file) => file.endsWith('.plist'))) {
      const words = [...(readOwn(join(folder, name)) ?? '').matchAll(/<string>([\s\S]*?)<\/string>/g)].map(([, word]) => word.replaceAll('&amp;', '&'));
      const scripts = words.flatMap((word) => word.match(/\/[\w./ -]*\.(?:sh|zsh|bash)\b/g) ?? []).map((path) => readOwn(path) ?? '');
      const text = [words.join(' ').replaceAll('\n', ' '), ...scripts].join('\n');
      if (here(text)) sources.push({ file: `~/Library/LaunchAgents/${safeLabel(name)}`, text });
    }
  } catch {
    // No such folder on this system.
  }
  const cron = spawnSync('crontab', ['-l'], { cwd: home, encoding: 'utf8', timeout: 5_000 });
  // A line of cron is one task. The others are blanked, so that the line numbers stay true.
  if (cron.status === 0) sources.push({ file: 'crontab', text: cron.stdout.split('\n').map((line) => (here(line) ? line : '')).join('\n') });
  return sources.flatMap(({ file, text }) => runsIn(text).map((run) => ({ file, ...run, ofThisMachine: true, line: file === 'crontab' ? run.line : null })));
}

function runsIn(text) {
  const runs = [];
  let glued = '';
  let start = 0;
  text.split('\n').forEach((line, i) => {
    if (line.length > 20_000) return;
    if (glued === '') start = i + 1;
    glued += line.replace(/\\$/, ' ');
    if (line.endsWith('\\') && glued.length < 20_000) return;
    if (!/^\s*(?:#|\/\/)/.test(glued) && RUNS_AGENT.test(glued)) runs.push({ line: start, steps: LIMITS_STEPS.test(glued), time: LIMITS_TIME.test(glued), strangers: false, withoutQuestions: SKIPS_QUESTIONS.test(glued) });
    glued = '';
  });
  return runs;
}

function agentRuns(workflows, files, read) {
  const runs = [];
  for (const workflow of workflows) {
    for (const job of workflow.jobs) {
      for (const step of job.steps) {
        const action = /^anthropics\/claude-code-action@/.test(step.uses ?? '');
        const text = action ? Object.values(step.input).join('\n') : step.run.replace(/\\\r?\n\s*/g, ' ');
        if (!action && !RUNS_AGENT.test(text)) continue;
        runs.push({
          file: workflow.file,
          line: step.line,
          steps: LIMITS_STEPS.test(text),
          time: job.timeLimit || step.timeLimit || LIMITS_TIME.test(text),
          strangers: 'pull_request_target' in workflow.events && job.steps.some((s) => STRANGERS_CODE.test(`${s.input.ref} ${s.input.repository}`)),
        });
      }
    }
  }
  for (const file of files.filter((path) => /\.(?:sh|bash|zsh|plist)$|(?:^|\/)(?:package\.json|[Mm]akefile|crontab)$/.test(path))) {
    runs.push(...runsIn(read(file) ?? '').map((run) => ({ file, ...run })));
  }
  return runs;
}

function installs(files, read, workflows) {
  const found = [];
  const locks = files.filter((file) => LOCKFILES[posix.basename(file)]);
  const manifests = files.filter((file) => posix.basename(file) === 'package.json' && !COPY.test(file));
  for (const file of manifests) {
    const text = read(file) ?? '';
    if (!/"(?:dev|optional)?[dD]ependencies"\s*:\s*\{\s*"/.test(text)) continue;
    const dir = posix.dirname(file);
    if (!locks.some((lock) => posix.dirname(lock) === '.' || dir === posix.dirname(lock) || dir.startsWith(`${posix.dirname(lock)}/`))) found.push({ file, line: null, what: 'no lockfile in git, every install may take other versions' });
  }
  const managers = new Map();
  for (const lock of locks.filter((file) => !COPY.test(file))) managers.set(posix.dirname(lock), new Set([...(managers.get(posix.dirname(lock)) ?? []), LOCKFILES[posix.basename(lock)]]));
  for (const [dir, names] of managers) if (names.size > 1) found.push({ file: dir === '.' ? 'package.json' : `${dir}/package.json`, line: null, what: `lockfiles of ${[...names].sort().join(' and ')}: which one is right?` });
  for (const workflow of workflows) {
    for (const job of workflow.jobs) {
      for (const step of job.steps) {
        if (/(?:^|[\n;&|]\s*)\s*(?:npm\s+(?:install|i)(?:\s+-[-\w=]+)*\s*(?=$|[\n;&|#])|\S+\s+install\b[^\n;&|]*--no-(?:frozen-lockfile|immutable))/.test(step.run)) {
          found.push({ file: workflow.file, line: step.line, what: 'installs without holding to the lockfile (npm ci holds to it)' });
        }
      }
    }
  }
  return { found, manifests: manifests.length, others: files.filter((file) => /^(?:pyproject\.toml|requirements\.txt|go\.mod|Cargo\.toml|Gemfile|composer\.json|pom\.xml|build\.gradle(?:\.kts)?)$/.test(file)) };
}

// A list of the keys that production needs, kept beside the code: `.env.production.example`, `prod.env.sample`.
const PRODUCTION_ENV = /(?:^|\/)(?:\.env\.prod(?:uction)?|prod(?:uction)?\.env)(?:\.[\w-]+)?$/;

/** Names only: the file may be a filled one, and its values are the business of SEC-01. */
function productionEnv(files, read) {
  const lists = files.filter((file) => PRODUCTION_ENV.test(file) && !COPY.test(file)).map((file) => ({
    file,
    names: [...(read(file) ?? '').matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/gm)].map(([, name]) => name).filter(isSecretName).map(safeKeyName),
  }));
  const [first] = lists.filter((list) => list.names.length > 0);
  return { file: first?.file ?? null, names: [...new Set(lists.flatMap((list) => list.names))] };
}

export function collectPipeline(project, home) {
  const { files: everything, notes } = project.walk();
  const own = ownOf(project);
  const files = own ? everything.filter((file) => own.has(file)) : everything;
  const commands = new Commands(project, files);
  const { read } = commands;
  const workflows = [];
  const broken = [];
  for (const file of files.filter((path) => WORKFLOW.test(path))) {
    try {
      workflows.push(readWorkflow(file, read(file) ?? ''));
    } catch {
      broken.push(file);
    }
  }
  let lock = null;
  try {
    lock = files.includes(LOCK) ? parseYaml(read(LOCK) ?? '') : null;
  } catch {
    broken.push(LOCK);
  }
  const secretNames = new Set(workflows.flatMap((w) => [...(read(w.file) ?? '').matchAll(/\bsecrets(?:\.|\[['"])([A-Za-z_]\w*)/g)].map(([, name]) => name)));
  const deploys = deployments(workflows, commands);
  const deployFiles = new Set(deploys.map((d) => d.file));
  const deployWorkflows = workflows.filter((w) => deployFiles.has(w.file));
  const pushed = deployWorkflows.filter((w) => 'push' in w.events && !(isMap(w.events.push) && 'tags' in w.events.push && !('branches' in w.events.push)));
  const scripts = [...commands.packages].flatMap(([dir, { scripts: own }]) => [...own].map(([name, text]) => [name, text, dir]));
  const byHand = scripts.filter(([name, text, dir]) => /deploy|release|publish/i.test(name) && commands.explain(text, 0, dir).deploys).map(([name]) => safeLabel(name));
  const backups = files.filter((file) => /^(?:.*[_.-])?(?:backup|restore|pg_dump)|^backups?\//i.test(file.split('/').slice(/(?:^|\/)backups?\/[^/]+$/i.test(file) ? -2 : -1).join('/')) && /\.(?:md|sh|ya?ml|service|timer|[cm]?[jt]s|py)$/.test(file) && !COPY.test(file) && !/(?:^|\/)(?:changes|archive|node_modules)\/|\.(?:test|spec)\.\w+$/.test(file));
  return {
    truncated: notes.truncated,
    workflows: workflows.map((w) => w.file),
    broken,
    secretNames: [...secretNames],
    productionEnv: productionEnv(everything, read),
    deploys,
    typed: files.some((file) => /(?:^|\/)tsconfig[^/]*\.json$/.test(file)) || files.some((file) => /\.(?:ts|tsx|mts|cts)$/.test(file) && !COPY.test(file)),
    pushed: pushed.map((w) => w.file),
    branches: [...new Set(pushed.flatMap((w) => list(w.events.push?.branches)).filter((name) => /^[\w./-]+$/.test(name)))].slice(0, 3),
    byHand,
    platform: files.filter((file) => PLATFORM.test(file)),
    otherCi: files.filter((file) => OTHER_CI.test(file)),
    strangers: strangers(workflows, lock),
    installs: installs(files, read, workflows),
    runs: [...agentRuns(workflows, files, read), ...(home ? ownRuns(home, project.root) : [])],
    instructions: files.filter((file) => INSTRUCTIONS.test(file) && (read(file) ?? '').trim().length > 0),
    ignoredInstructions: own ? everything.filter((file) => INSTRUCTIONS.test(file) && !own.has(file)) : [],
    projectSettingsShared: files.includes('.claude/settings.json'),
    owners: ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'].filter((file) => files.includes(file)).some((file) => /^\s*(?:\*|\/?\.github(?:\/\S*)?)\s+\S*@/m.test(read(file) ?? '')),
    judges: [...workflows.map((w) => w.file), ...files.filter((file) => /^(?:\.githooks|\.husky)\/(?!_)[^/.]+$|^lefthook\.ya?ml$|^\.pre-commit-config\.yaml$/.test(file))],
    rollback: [
      ...deployWorkflows.filter((w) => isMap(w.events.workflow_dispatch?.inputs) && Object.keys(w.events.workflow_dispatch.inputs).some((name) => /^(?:ref|sha|commit|tag|version|image)/i.test(name))).map((w) => w.file),
      ...files.filter((file) => /rollback|roll-back/i.test(posix.basename(file)) && !COPY.test(file)),
      ...scripts.filter(([name]) => /rollback/i.test(name)).map(([name]) => `package.json  ${safeLabel(name)}`),
    ],
    backups,
    restoreTrials: backups.flatMap((file) => trialSections(file, read(file) ?? '').map(({ from }) => `${file}:${from + 1}`)).slice(0, 3),
    // A line inside such a section speaks of the commands, not of a day on which somebody ran them.
    restoreNotes: backups.flatMap((file) => {
      const text = read(file) ?? '';
      const trials = trialSections(file, text);
      return restoreNotes(file, text).filter((place) => !trials.some(({ from, to }) => Number(place.slice(place.lastIndexOf(':') + 1)) > from && Number(place.slice(place.lastIndexOf(':') + 1)) <= to));
    }),
    backupPlaces: [...new Set(backups.flatMap((file) => [...(read(file) ?? '').matchAll(/(?<![\w/.])([A-Za-z][\w-]{0,40}):[\w/]/g)].map(([, name]) => name)))],
    production: files.filter((file) => /(?:^|\/)(?:docker-)?compose[^/]*\.ya?ml$/.test(file) && /^\s*image:\s*['"]?\S*(?:postgres|postgis|mysql|mariadb|mongo)/im.test(read(file) ?? '')),
  };
}
