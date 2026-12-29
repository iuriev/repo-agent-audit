import { join } from 'node:path';
import { evidenceOf } from './answers.js';
import { isolation } from './checks/isolation.js';
import { rest } from './checks/pipeline.js';
import { security } from './checks/security.js';
import { collectClaude, pluginFolders } from './collect/claude.js';
import { cloudTasksHere } from './collect/cloud.js';
import { collectMentions } from './collect/mentions.js';
import { Project } from './collect/files.js';
import { collectGit, commitsBehind, hasRemote, isEnvFile, localOnly } from './collect/git.js';
import { collectGitHub } from './collect/github.js';
import { collectIsolation } from './collect/isolation.js';
import { collectMachine, machineAlone } from './collect/machine.js';
import { collectPipeline } from './collect/pipeline.js';
import { collectProject } from './collect/project.js';
import { accessOf, collectProtection, hostingBuilds, lastRuns, remoteWorkflows, repositoryHere, seesRepository, tokenOf, tokenWrites } from './collect/protection.js';
import { Reader } from './collect/reader.js';
import { repositoriesIn, repositoryOfFile } from './collect/repositories.js';
import { withoutTokens } from './collect/secrets.js';
import { levelsOf } from './levels.js';
import { OF_REPOSITORY, merged } from './merge.js';
import { printable } from './printable.js';
import { QUESTIONS } from './questions.js';

export const SCHEMA_VERSION = 1;
export const DIRECTIONS = ['security', 'isolation', 'pipeline', 'delivery', 'fleet'];

class NotCollected extends Error {}

/** A part that broke is remembered without its message, which could quote a file. */
function lazyFacts(parts) {
  const facts = {};
  for (const [name, collect] of Object.entries(parts)) {
    let state;
    Object.defineProperty(facts, name, {
      get() {
        if (!state) {
          try {
            state = { value: collect() };
          } catch {
            state = { broken: true };
          }
        }
        if (state.broken) throw new NotCollected(name);
        return state.value;
      },
    });
  }
  return facts;
}

/** Everything that leaves goes through here, for people and for programs alike. */
const outgoing = (text) => printable(withoutTokens(text));

const STATUS = { pass: 'pass', fail: 'fail', none: 'not applicable' };

/** Things worth knowing that are no failure. One that is no longer at its place is left out. */
function seenBy(id, record, reader) {
  const words = QUESTIONS[id].traits ?? {};
  return (Array.isArray(record.traits) ? record.traits : []).flatMap((trait) => {
    const line = Object.hasOwn(words, trait.what) ? reader().find(trait) : null;
    return line === null ? [] : [outgoing(`${words[trait.what]}: ${trait.file}:${line}  ${reader().quote(trait.file, line)}`)];
  });
}

/** What two agents read in the code counts when it is about this finding and the lines they named are there. */
function readingOf(id, record, evidence, reader) {
  const option = record?.evidence === evidence && QUESTIONS[id].options.find((o) => o.id === record.option);
  if (!option || !Array.isArray(record.places) || record.places.length === 0) return null;
  let places;
  try {
    places = record.places.map((place) => ({ file: place.file, line: reader().find(place) }));
  } catch {
    return null;
  }
  if (places.some((place) => place.line === null)) return null;
  return { means: option.means, shown: { answer: option.id, text: option.text, places: places.map((p) => outgoing(`${p.file}:${p.line}`)), quotes: places.map((p) => outgoing(reader().quote(p.file, p.line))), seen: seenBy(id, record, reader) } };
}

/** Adds what the owner said in this run. An answer fills a gap; it never turns a failure into a pass. */
function withOwner(result, given, reader) {
  if (result.status === 'fail' || !result.askable) return result;
  const evidence = evidenceOf(result.id, result.found, result.note, result.basis);
  const { text, ask, step, options } = QUESTIONS[result.id];
  const question = { text, ask, step, options: options.map(({ id, text: words }) => ({ id, text: words })) };
  const record = given.answers.find((answer) => answer.id === result.id);
  const chosen = record?.evidence === evidence ? options.find((option) => option.id === record.option) : null;
  const read = given.readings.find((reading) => reading.id === result.id);
  const reading = QUESTIONS[result.id].read ? readingOf(result.id, read, evidence, reader) : null;
  const toRead = QUESTIONS[result.id].read && !reading ? QUESTIONS[result.id].read : undefined;
  const traits = toRead && QUESTIONS[result.id].traits ? Object.keys(QUESTIONS[result.id].traits) : undefined;
  // An answer or a reading with the code of another finding is not used, and the report says so.
  if (!chosen && !reading) return { ...result, evidence, question, toRead, traits, misfit: Boolean(record || read) };
  // Each of these was seen by one agent only. That is worth a look, and no proof of a failure.
  if (reading?.means === 'fail' && QUESTIONS[result.id].onePlace && !read.together) {
    const apart = reading.shown.places.map((place, i) => ({ place, quote: reading.shown.quotes[i] }));
    return { ...result, status: 'not checked', note: 'Agents named different places, each seen by one of them only. Look at these lines.', evidence, apart, seen: reading.shown.seen, misfit: false };
  }
  // The worse of the two counts: neither a word nor a reading can hide what the other one saw.
  const means = [chosen?.means, reading?.means];
  const status = STATUS[means.includes('fail') ? 'fail' : reading?.means ?? chosen.means];
  const owner = chosen ? { answer: chosen.id, text: chosen.text } : undefined;
  return { ...result, status, evidence, question, toRead, traits, owner, reading: reading?.shown };
}

/** A key file is only on this machine when the repository that it lies in says so. */
function localOnlyIn(project, files) {
  const byRepository = Map.groupBy(files, (file) => repositoryOfFile(project, file));
  return new Set([...byRepository].flatMap(([name, own]) => {
    const start = name ? `${name}/` : '';
    return [...localOnly(join(project.root, name), own.map((file) => file.slice(start.length)))].map((file) => start + file);
  }));
}

/** Everything the checks may ask for, collected when the first one asks. `inside`: a repository within the project. */
function factsOf({ project, home, machine, github, tryWrite, cloudTasks, tried, inside = false }) {
  const facts = lazyFacts({
    project: () => collectProject(project),
    mentions: () => collectMentions(project, [...new Set([...facts.project.keys.filter((key) => isEnvFile(key.file)), ...(facts.machine?.traces.seen ?? [])].map((key) => key.name).filter((name) => /^\w+$/.test(name)))], facts.machine?.hosts ?? [], (facts.machine?.sshKeys ?? []).map((key) => key.name), facts.machine?.hostKeys ?? []),
    git: () => collectGit(project.root),
    localKeyFiles: () => localOnlyIn(project, [...new Set(facts.project.keys.map((key) => key.file))]),
    claude: () => collectClaude(project, machine ? home : null),
    isolation: () => collectIsolation(project, machine),
    pipeline: () => collectPipeline(project, machine ? home : null),
    protection: () => (machine && github ? collectProtection(project.root, home, facts.pipeline.branches) : null),
    rollbackRuns: () => (machine && github ? lastRuns(project.root, home, facts.pipeline.rollback.filter((file) => facts.pipeline.workflows.includes(file))) : new Map()),
    repository: () => (machine ? repositoryHere(project.root, home) : null),
    remoteWorkflows: () => (machine && github ? remoteWorkflows(project.root, home, facts.pipeline.workflows) : null),
    cloud: () => (machine && cloudTasks ? cloudTasksHere(cloudTasks, project.root, facts.repository) : null),
    hostingBuilds: () => (machine && github ? hostingBuilds(project.root, home) : null),
    tried: () => tried,
    looked: () => ({ machine, github: machine && github }),
    machine: () => (machine ? (inside ? machineAlone(home) : collectMachine(home, project.root)) : null),
    github: () => {
      if (!machine || !github) return null;
      const found = collectGitHub(home);
      const onGitHub = found.accounts.filter((account) => account.host === 'github.com');
      // With one account there is nothing to choose from, whatever the gh program prints about it.
      const active = (onGitHub.find((account) => account.active) ?? (onGitHub.length === 1 ? onGitHub[0] : null))?.name ?? null;
      const sees = found.installed ? seesRepository(facts.repository, home) : null;
      // A token that names its scopes has told enough. One that names none is tried, when the owner said so.
      const writes = (token) => (tryWrite && found.installed ? tokenWrites(facts.repository, home, token, sees === true) : null);
      return {
        ...found,
        active,
        sees,
        environmentWrites: new Map(found.tokenInEnvironment.map((name) => [name, writes(process.env[name])])),
        accounts: found.accounts.map((account) => ({ ...account, access: account.host === 'github.com' ? accessOf(facts.repository, home, account.name) : null, writes: account.host === 'github.com' && account.scopes === null && tryWrite ? writes(tokenOf(home, account.name)) : null })),
      };
    },
  });
  return facts;
}

function resultOf({ run }, facts) {
  try {
    return run(facts);
  } catch (error) {
    return { status: 'not checked', found: [], note: error instanceof NotCollected ? `Could not read this part: ${error.message}.` : 'The check itself broke.' };
  }
}

const CHECKS = [...security, ...isolation, ...rest];

export const repositoriesOf = (root) => repositoriesIn(new Project(root)).names;

/** What one repository inside the project answers for itself. */
export function partOf({ root, name, home, machine = false, github = false, tryWrite = false, cloudTasks = null }) {
  const project = new Project(join(new Project(root).root, name));
  const facts = factsOf({ project, home, machine, github, tryWrite, cloudTasks, tried: new Map(), inside: true });
  return { behind: commitsBehind(project.root), results: Object.fromEntries(CHECKS.filter(({ id }) => OF_REPOSITORY.has(id)).map((check) => [check.id, resultOf(check, facts)])) };
}

/**
 * `answers`, `readings` and `tried` are what this run was told. Nothing is read from an earlier one, and nothing is kept.
 * `parts` are the repositories inside that were read already (src/part.js); one that is missing is read here.
 */
export function audit({ root, home, machine = false, github = false, tryWrite = false, cloudTasks = null, answers = [], readings = [], tried = new Map(), parts = new Map() }) {
  const project = new Project(root);
  const facts = factsOf({ project, home, machine, github, tryWrite, cloudTasks, tried });
  const { names, skipped } = repositoriesIn(project);
  const inner = names.map((name) => ({ name, ...(parts.get(name) ?? partOf({ root, name, home, machine, github, tryWrite, cloudTasks })) }));
  const hasAddress = inner.length > 0 && hasRemote(project.root);
  let reader;
  const results = CHECKS.map(({ run, ...check }) => {
    let result = resultOf({ run }, facts);
    if (inner.length > 0 && OF_REPOSITORY.has(check.id)) result = merged(project.root, check.id, [{ name: '', result, repository: hasAddress }, ...inner.map((part) => ({ name: part.name, result: part.results[check.id] }))]);
    const shown = { ...check, next: result.nextToo ? `${check.next} ${result.nextToo}` : check.next, look: result.look ? { ...result.look, what: outgoing(result.look.what), seen: result.look.seen.map(outgoing) } : undefined, status: result.status, found: result.found.map(outgoing), note: result.note ? outgoing(result.note) : null, detail: (result.detail ?? []).map(outgoing), canTry: (result.canTry ?? []).map(outgoing), basis: result.basis, askable: result.askable, step: result.step ?? undefined, repositories: result.repositories };
    const { askable, basis, ...complete } = withOwner(shown, { answers, readings }, () => (reader ??= new Reader(project, () => (machine ? pluginFolders(project, home) : []))));
    return complete;
  });
  const counted = (direction) => results.filter((r) => r.direction === direction);
  return {
    schemaVersion: SCHEMA_VERSION,
    looked: { project: true, machine, github: machine && github },
    behind: commitsBehind(project.root),
    repositories: names.length + skipped.length > 0 ? { read: names, skipped, behind: inner.filter((part) => part.behind > 0).map((part) => part.name) } : undefined,
    levels: Object.fromEntries(DIRECTIONS.map((direction) => [direction, { ...levelsOf(counted(direction)), saidByOwner: counted(direction).filter((r) => r.owner && !r.reading).length, readInCode: counted(direction).filter((r) => r.reading).length, yoursToCheck: counted(direction).filter((r) => r.status === 'yours to check').length, applied: counted(direction).filter((r) => r.status !== 'not applicable').length }])),
    tried: tried.size > 0 ? [...tried].map(([code, state]) => `${code}=${state}`) : undefined,
    results,
  };
}
