import { evidenceOf, itemCode, leftOn, readAnswers, standing } from './answers.js';
import { isolation } from './checks/isolation.js';
import { rest } from './checks/pipeline.js';
import { security } from './checks/security.js';
import { collectClaude, pluginFolders } from './collect/claude.js';
import { collectMentions } from './collect/mentions.js';
import { Project } from './collect/files.js';
import { collectGit, commitsBehind, isEnvFile } from './collect/git.js';
import { collectGitHub } from './collect/github.js';
import { collectIsolation } from './collect/isolation.js';
import { collectMachine } from './collect/machine.js';
import { collectPipeline } from './collect/pipeline.js';
import { collectProject } from './collect/project.js';
import { accessOf, collectProtection, lastRuns, repositoryHere, seesRepository } from './collect/protection.js';
import { Reader } from './collect/reader.js';
import { withoutTokens } from './collect/secrets.js';
import { levelsOf } from './levels.js';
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
    return line === null ? [] : [outgoing(`${words[trait.what]}: ${trait.file}:${line}`)];
  });
}

/** What two agents read in the code counts as long as the lines they named are still there. */
function readingOf(id, record, evidence, now, reader) {
  const option = standing(record, evidence, now) === 'fresh' && QUESTIONS[id].options.find((o) => o.id === record.option);
  if (!option || !Array.isArray(record.places) || record.places.length === 0) return null;
  let places;
  try {
    places = record.places.map((place) => ({ file: place.file, line: reader().find(place) }));
  } catch {
    return null;
  }
  if (places.some((place) => place.line === null)) return null;
  return { means: option.means, shown: { answer: option.id, text: option.text, on: record.on, places: places.map((p) => outgoing(`${p.file}:${p.line}`)), seen: seenBy(id, record, reader) } };
}

/** Adds what the owner said. An answer fills a gap; it never turns a failure into a pass. */
function withOwner(result, saved, now, reader) {
  const evidence = evidenceOf(result.id, result.found, result.note, result.basis);
  const whole = leftOn(saved.accepted[result.id], evidence, now);
  // Each line can be left on purpose alone: the key of a dead site, and not the live key that fails the same check.
  const items = result.found.map((text) => ({ text, code: itemCode(result.id, text), leftOnPurpose: whole ?? leftOn(saved.accepted[result.id], itemCode(result.id, text), now) }));
  const leftOnPurpose = whole ?? (items.length > 0 && items.every((item) => item.leftOnPurpose) ? items.map((item) => item.leftOnPurpose).sort().at(-1) : null);
  if (result.status === 'fail') return { ...result, evidence, leftOnPurpose, items };
  if (!result.askable) return result;
  const { text, ask, step, options } = QUESTIONS[result.id];
  const question = { text, ask, step, options: options.map(({ id, text: words }) => ({ id, text: words })) };
  const record = saved.answers[result.id];
  const state = standing(record, evidence, now);
  const chosen = state === 'fresh' ? options.find((option) => option.id === record.option) : null;
  const reading = QUESTIONS[result.id].read ? readingOf(result.id, saved.readings?.[result.id], evidence, now, reader) : null;
  const toRead = QUESTIONS[result.id].read && !reading ? QUESTIONS[result.id].read : undefined;
  const traits = toRead && QUESTIONS[result.id].traits ? Object.keys(QUESTIONS[result.id].traits) : undefined;
  if (!chosen && !reading) return { ...result, evidence, question, toRead, traits, outdated: Boolean(record) };
  // The worse of the two counts: neither a word nor a reading can hide what the other one saw.
  const means = [chosen?.means, reading?.means];
  const status = STATUS[means.includes('fail') ? 'fail' : reading?.means ?? chosen.means];
  const owner = chosen ? { answer: chosen.id, text: chosen.text, on: record.on } : undefined;
  return { ...result, status, evidence, question, toRead, traits, owner, reading: reading?.shown, leftOnPurpose: status === 'fail' ? leftOnPurpose : null, items: status === 'fail' ? items : undefined };
}

export function audit({ root, home, machine = false, github = false, answers = true, now = Date.now() }) {
  const project = new Project(root);
  const facts = lazyFacts({
    project: () => collectProject(project),
    mentions: () => collectMentions(project, [...new Set([...facts.project.keys.filter((key) => isEnvFile(key.file)), ...(facts.machine?.traces.seen ?? [])].map((key) => key.name).filter((name) => /^\w+$/.test(name)))], facts.machine?.hosts ?? [], (facts.machine?.sshKeys ?? []).map((key) => key.name), facts.machine?.hostKeys ?? []),
    git: () => collectGit(project.root),
    claude: () => collectClaude(project, machine ? home : null),
    isolation: () => collectIsolation(project, machine),
    pipeline: () => collectPipeline(project, machine ? home : null),
    protection: () => (machine && github ? collectProtection(project.root, home, facts.pipeline.branches) : null),
    rollbackRuns: () => (machine && github ? lastRuns(project.root, home, facts.pipeline.rollback.filter((file) => facts.pipeline.workflows.includes(file))) : new Map()),
    repository: () => (machine ? repositoryHere(project.root, home) : null),
    tried: () => (Array.isArray(saved.tried) ? saved.tried : []),
    looked: () => ({ machine, github: machine && github }),
    machine: () => (machine ? collectMachine(home, project.root) : null),
    github: () => {
      if (!machine || !github) return null;
      const found = collectGitHub(home);
      const onGitHub = found.accounts.filter((account) => account.host === 'github.com');
      // With one account there is nothing to choose from, whatever the gh program prints about it.
      const active = (onGitHub.find((account) => account.active) ?? (onGitHub.length === 1 ? onGitHub[0] : null))?.name ?? null;
      return { ...found, active, sees: found.installed ? seesRepository(facts.repository, home) : null, accounts: found.accounts.map((account) => ({ ...account, access: account.host === 'github.com' ? accessOf(facts.repository, home, account.name) : null })) };
    },
  });
  let saved = { answers: {}, accepted: {} };
  let answersBroken = false;
  let reader;
  try {
    if (answers) saved = readAnswers(project.root, home);
  } catch {
    answersBroken = true;
  }
  const results = [...security, ...isolation, ...rest].map(({ run, ...check }) => {
    let result;
    try {
      result = run(facts);
    } catch (error) {
      result = { status: 'not checked', found: [], note: error instanceof NotCollected ? `Could not read this part: ${error.message}.` : 'The check itself broke.' };
    }
    const shown = { ...check, status: result.status, found: result.found.map(outgoing), note: result.note ? outgoing(result.note) : null, detail: (result.detail ?? []).map(outgoing), canTry: (result.canTry ?? []).map(outgoing), basis: result.basis, askable: result.askable };
    const { askable, basis, ...complete } = withOwner(shown, saved, now, () => (reader ??= new Reader(project, () => (machine ? pluginFolders(project, home) : []))));
    return complete;
  });
  const counted = (direction) => results.filter((r) => r.direction === direction);
  return {
    schemaVersion: SCHEMA_VERSION,
    looked: { project: true, machine, github: machine && github },
    answersBroken,
    behind: commitsBehind(project.root),
    levels: Object.fromEntries(DIRECTIONS.map((direction) => [direction, { ...levelsOf(counted(direction)), saidByOwner: counted(direction).filter((r) => r.owner && !r.reading).length, readInCode: counted(direction).filter((r) => r.reading).length }])),
    results,
  };
}
