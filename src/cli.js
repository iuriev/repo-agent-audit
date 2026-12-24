#!/usr/bin/env node
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { DIRECTIONS, audit } from './audit.js';
import { toText } from './report.js';

const HELP = `repo-agent-audit [folder] [options]

Shows what an AI coding agent could break in a project. Changes nothing, prints no values of keys.

  --machine            also look at your own files outside the project: SSH keys, saved sign-ins, histories
  --github             with --machine: ask the gh program what its access allows (goes to the network)
  --json               print the result for a program
  --min security=1     exit with 1 when the proven level is lower
  --help
`;

function main() {
  let options;
  try {
    options = parseArgs({
      allowPositionals: true,
      options: { machine: { type: 'boolean' }, github: { type: 'boolean' }, json: { type: 'boolean' }, min: { type: 'string', multiple: true }, help: { type: 'boolean', short: 'h' } },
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
  let result;
  try {
    result = audit({ root: positionals[0] ?? '.', home: homedir(), machine: values.machine, github: values.github });
  } catch {
    process.stderr.write('Cannot open this folder.\n');
    return 2;
  }
  process.stdout.write(values.json ? `${JSON.stringify(result, null, 2)}\n` : toText(result));
  return minimums.some(([, direction, level]) => result.levels[direction].proven < Number(level)) ? 1 : 0;
}

process.exitCode = main();
