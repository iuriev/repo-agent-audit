import { at, fail, none, pass, question, unknown } from './results.js';

const list = (items, text) => items.map((item) => `${at(item)}  ${text(item)}`);
const TRY = 'To be sure, make a second working tree and run again with --machine: the two are compared.';

export const isolation = [
  {
    id: 'ISO-01',
    level: 1,
    title: 'Scripts stop only their own processes',
    why: 'Two agents work at once. A command that stops by name or by port also stops the work of the other one.',
    next: 'Remember the number of the process you started and stop that one, or check its folder first.',
    run({ isolation: facts }) {
      if (facts.stops.length > 0) return fail(list(facts.stops, (s) => s.what));
      return facts.truncated ? unknown('The project has too many files, some were not read.') : pass('commands an agent types by itself are not visible here');
    },
  },
  {
    id: 'ISO-02',
    level: 2,
    title: 'Ports can be changed and never move silently',
    why: 'If a busy port is replaced silently, an agent opens the usual address and checks the code of somebody else.',
    next: 'Take the port from a variable, and stop with an error when it is busy (strictPort in Vite, --port in Next.js).',
    run({ isolation: facts }) {
      const bad = facts.servers.filter((s) => s.state === 'fixed' || s.state === 'moves');
      if (bad.length > 0) return fail(list(bad, (s) => `${s.name}: ${s.state === 'fixed' ? 'the port is fixed, a second tree cannot start' : 'moves to another port silently'}`));
      const unclear = facts.servers.filter((s) => s.state === 'unknown');
      if (unclear.length > 0) return question('It is not clear which port these take. What happens when it is busy?', list(unclear, (s) => s.name));
      return facts.servers.length > 0 ? pass() : none('no script that starts a development server');
    },
  },
  {
    id: 'ISO-03',
    level: 2,
    title: 'A second working tree gets its own database',
    why: 'One agent cleans or migrates the shared database, and the tests of the other one fail without a reason in its code.',
    next: 'Create a database per working tree in the script that prepares it.',
    run({ isolation: facts }) {
      if (facts.databases.length === 0) return none('no local database found');
      const trees = facts.trees ?? [];
      const shared = trees.flatMap((t) => t.same.map((name) => `tree ${t.tree}  ${name} is the same as in the main tree`));
      if (shared.length > 0) return fail(shared);
      if (trees.length > 0 && trees.every((t) => t.compared > 0)) return pass(`compared with ${trees.length} other working tree(s)`);
      return facts.setup.length > 0
        ? question(`A script seems to prepare working trees. Does it create a database for each? ${TRY}`, facts.setup.slice(0, 5))
        : question(`No script prepares a second working tree. Which database would it use? ${TRY}`, facts.databases);
    },
  },
  {
    id: 'ISO-04',
    level: 2,
    title: 'Working trees share no env files, packages or container names',
    why: 'A change of a package or a setting in one tree breaks the other one, or both start the same container.',
    next: 'Install packages and write env files per tree. Leave container names to Docker Compose.',
    run({ isolation: facts }) {
      const linked = (facts.trees ?? []).flatMap((t) => t.links.map((name) => `tree ${t.tree}  ${name} is a link`));
      const found = [...list(facts.shares, (s) => s.what), ...linked];
      return found.length > 0 ? fail(found) : pass('env files copied by hand are not visible here');
    },
  },
  {
    id: 'ISO-05',
    level: 2,
    title: 'Background jobs run only when switched on',
    why: 'Every copy of the project that starts would run them too: the same mail twice, the same download twice.',
    next: 'Start jobs only when a variable says so, and set it in production alone.',
    run({ isolation: facts }) {
      const jobs = [...new Set(facts.jobs)];
      if (jobs.length === 0) return none('no known library for scheduled jobs; plain timers are not looked for');
      const open = facts.switches.filter((s) => s.kind === 'off by hand');
      const found = list(open, () => 'runs until somebody switches it off');
      if (open.length > 0) {
        return open.every((s) => s.setup) ? question('Jobs run by default, and a script that prepares working trees names the switch. Does it switch them off there?', found) : fail(found);
      }
      return facts.switches.length > 0 ? question('Some jobs wait to be switched on. Do all of them?', jobs) : question('No switch was found. Do these jobs run in every copy of the project that starts?', jobs);
    },
  },
].map((check) => ({ ...check, direction: 'isolation' }));
