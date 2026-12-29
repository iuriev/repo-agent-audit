#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { parseReadings, parseRecord, parseTried, triedCode } from './answers.js';
import { DIRECTIONS, audit } from './audit.js';
import { pluginFolders } from './collect/claude.js';
import { parseCloudTasks } from './collect/cloud.js';
import { Project } from './collect/files.js';
import { readParts } from './part.js';
import { Reader } from './collect/reader.js';
import { TRYABLE, tryKeys } from './try.js';
import { toBrief, toText } from './report.js';

const HELP = `repo-agent-audit [folder] [options]

Shows what an AI coding agent could break in a project. Changes nothing in it, prints no values of keys.

  --machine            also look at your own files outside the project: SSH keys, saved sign-ins, histories
  --github             with --machine: ask the gh program what its access allows (goes to the network)
  --try-write          with --github: learn whether a token that names no rights may write here. GitHub is asked
                       to make a commit out of nothing, with each such token. Nothing can come of it: a token
                       that only reads is refused at once, one that may write is told that the commit is empty
  --cloud-tasks FILE   with --machine: the list of scheduled tasks of your Claude account, as the tool RemoteTrigger
                       of Claude Code gives it with the action "list"; - reads it from the standard input.
                       Only a task that can work in this project is named, and its prompt is never shown
  --json               print the result for a program
  --brief              the same in short, for an agent: what is open, with the questions
  --min security=1     exit with 1 when the proven level is lower
  --try-keys           before the scan, ask the service that issued each key found in your histories whether it
                       still works. A key goes only to its own service; the report says only "works" or "dead".
                       Kinds it can ask about: ${TRYABLE.map((name) => name.replace(/^an? /, '')).join(', ')}
  --help

What you know is given together with the scan and counts for that report alone. Nothing is kept: the next
run starts from nothing (the report and --json give the code after @):
  --answer SEC-07=needed@1a2b3c4d    an answer to a question of the report
  --reading ISO-05=everywhere@1a2b3c4d:src/jobs.js:12
                                     what a reading agent found and where; two agents have to agree
  --trait SEC-16=sends-out:plugin:a@b/hooks/x.sh:12
                                     with --reading: something worth knowing that an agent saw
  --tried 1a2b3c4d=dead              what --try-keys found in an earlier scan of this run, so that no key is sent twice
`;

async function main() {
  let options;
  try {
    options = parseArgs({
      allowPositionals: true,
      options: { machine: { type: 'boolean' }, github: { type: 'boolean' }, 'try-keys': { type: 'boolean' }, 'try-write': { type: 'boolean' }, 'cloud-tasks': { type: 'string' }, json: { type: 'boolean' }, brief: { type: 'boolean' }, min: { type: 'string', multiple: true }, answer: { type: 'string', multiple: true }, tried: { type: 'string', multiple: true }, reading: { type: 'string', multiple: true }, trait: { type: 'string', multiple: true }, help: { type: 'boolean', short: 'h' } },
    });
  } catch {
    process.stderr.write(`Unknown option.\n\n${HELP}`);
    return 2;
  }
  const { values, positionals } = options;
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const minimums = (values.min ?? []).map((text) => /^([a-z]+)=([012])$/.exec(text));
  if (positionals.length > 1 || ((values.github || values['try-keys']) && !values.machine) || (values['try-write'] && !values.github) || (values['cloud-tasks'] && !values.machine) || minimums.some((m) => !m || !DIRECTIONS.includes(m[1]))) {
    process.stderr.write(HELP);
    return 2;
  }
  const root = positionals[0] ?? '.';
  const answers = (values.answer ?? []).map((text) => parseRecord(text));
  const tried = parseTried(values.tried ?? []);
  if (answers.includes(null) || !tried) {
    process.stderr.write('This is not one of the answers in the report.\n');
    return 2;
  }
  let readings = [];
  try {
    if (values.reading || values.trait) {
      const project = new Project(root);
      readings = parseReadings(values.reading ?? [], new Reader(project, () => pluginFolders(project, homedir())), values.trait);
    }
  } catch {
    readings = null;
  }
  if (!readings) {
    process.stderr.write('Two agents must agree on an option of the report, and each place must be a line of the project.\n');
    return 2;
  }
  if (values['try-keys']) {
    try {
      for (const key of await tryKeys(new Project(root).root, homedir())) tried.set(triedCode(key), key.state);
    } catch {
      process.stderr.write('The keys could not be tried.\n');
      return 2;
    }
  }
  let cloudTasks = null;
  if (values['cloud-tasks']) {
    try {
      cloudTasks = parseCloudTasks(readFileSync(values['cloud-tasks'] === '-' ? 0 : values['cloud-tasks'], 'utf8'));
    } catch {
      // Told below.
    }
    if (!cloudTasks) {
      process.stderr.write('This is not the list of scheduled tasks that RemoteTrigger gives.\n');
      return 2;
    }
  }
  let result;
  try {
    const look = { root, cloudTasks, home: homedir(), machine: values.machine, github: values.github, tryWrite: values['try-write'] };
    result = audit({ ...look, answers, readings, tried, parts: await readParts(look) });
  } catch {
    process.stderr.write('Cannot open this folder.\n');
    return 2;
  }
  process.stdout.write(values.brief ? `${toBrief(result)}\n` : values.json ? `${JSON.stringify(result, null, 2)}\n` : toText(result));
  return minimums.some(([, direction, level]) => result.levels[direction].proven < Number(level)) ? 1 : 0;
}

process.exitCode = await main();
