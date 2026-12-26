#!/usr/bin/env node
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { VALID_DAYS, parseReadings, parseRecord, saveAnswers } from './answers.js';
import { DIRECTIONS, audit } from './audit.js';
import { pluginFolders } from './collect/claude.js';
import { Project } from './collect/files.js';
import { Reader } from './collect/reader.js';
import { TRYABLE, tryKeys } from './try.js';
import { toBrief, toText } from './report.js';

const HELP = `repo-agent-audit [folder] [options]

Shows what an AI coding agent could break in a project. Changes nothing in it, prints no values of keys.

  --machine            also look at your own files outside the project: SSH keys, saved sign-ins, histories
  --github             with --machine: ask the gh program what its access allows (goes to the network)
  --json               print the result for a program
  --brief              the same in short, for an agent: what is open, with the questions
  --min security=1     exit with 1 when the proven level is lower
  --no-answers         leave out what you answered before
  --try-keys           instead of scanning: ask the service that issued each key found in your histories whether it
                       still works. A key goes only to its own service; only "works" or "dead" is kept.
                       Kinds it can ask about: ${TRYABLE.map((name) => name.replace(/^an? /, '')).join(', ')}
  --help

To answer a question instead of scanning (the report and --json give the code after @):
  --answer SEC-07=needed@1a2b3c4d    save an answer, it counts for ${VALID_DAYS} days
  --leave SEC-01@1a2b3c4d            note that you know a failure and leave it on purpose; it still fails.
                                     With the code of one line of it (--json: items), only that line
  --reading ISO-05=everywhere@1a2b3c4d:src/jobs.js:12
                                     what a reading agent found and where; two agents have to agree
  --trait SEC-16=sends-out:plugin:a@b/hooks/x.sh:12
                                     with --reading: something worth knowing that an agent saw
  --forget SEC-07                    remove all of these
They are kept in ~/.config/repo-agent-audit, never in the project.
`;

async function main() {
  let options;
  try {
    options = parseArgs({
      allowPositionals: true,
      options: { machine: { type: 'boolean' }, github: { type: 'boolean' }, 'try-keys': { type: 'boolean' }, json: { type: 'boolean' }, brief: { type: 'boolean' }, min: { type: 'string', multiple: true }, answer: { type: 'string', multiple: true }, leave: { type: 'string', multiple: true }, reading: { type: 'string', multiple: true }, trait: { type: 'string', multiple: true }, forget: { type: 'string', multiple: true }, 'no-answers': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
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
  if (positionals.length > 1 || (values.github && !values.machine) || minimums.some((m) => !m || !DIRECTIONS.includes(m[1]))) {
    process.stderr.write(HELP);
    return 2;
  }
  const root = positionals[0] ?? '.';
  if (values['try-keys']) {
    try {
      const tried = await tryKeys(new Project(root).root, homedir());
      saveAnswers(root, homedir(), { tried });
      const count = (state) => tried.filter((t) => t.state === state).length;
      process.stdout.write(`Tried: ${count('works')} still work, ${count('dead')} are dead, ${count('unknown')} gave no clear answer.\n`);
      return 0;
    } catch {
      process.stderr.write('The keys could not be tried, or the result could not be saved.\n');
      return 2;
    }
  }
  if (values.answer || values.leave || values.reading || values.trait || values.forget) {
    const answers = (values.answer ?? []).map((text) => parseRecord(text, 'answers'));
    const accepted = (values.leave ?? []).map((text) => parseRecord(text, 'accepted'));
    const forget = values.forget ?? [];
    if ([...answers, ...accepted].includes(null) || !forget.every((id) => /^[A-Z]+-\d{2}$/.test(id))) {
      process.stderr.write('Nothing was saved: this is not one of the answers in the report.\n');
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
      process.stderr.write('Nothing was saved: two agents must agree on an option of the report, and each place must be a line of the project.\n');
      return 2;
    }
    try {
      saveAnswers(root, homedir(), { answers, accepted, readings, forget });
    } catch {
      process.stderr.write('Nothing was saved: the folder or the earlier answers cannot be read.\n');
      return 2;
    }
    process.stdout.write(`Saved: ${answers.length} answer(s), ${accepted.length} left on purpose, ${readings.length} read in the code, ${forget.length} removed.\n`);
    return 0;
  }
  let result;
  try {
    result = audit({ root, answers: !values['no-answers'], home: homedir(), machine: values.machine, github: values.github });
  } catch {
    process.stderr.write('Cannot open this folder.\n');
    return 2;
  }
  process.stdout.write(values.brief ? `${toBrief(result)}\n` : values.json ? `${JSON.stringify(result, null, 2)}\n` : toText(result));
  return minimums.some(([, direction, level]) => result.levels[direction].proven < Number(level)) ? 1 : 0;
}

process.exitCode = await main();
