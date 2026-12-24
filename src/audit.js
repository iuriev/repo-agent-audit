import { isolation } from './checks/isolation.js';
import { rest } from './checks/pipeline.js';
import { security } from './checks/security.js';
import { collectClaude } from './collect/claude.js';
import { Project } from './collect/files.js';
import { collectGit } from './collect/git.js';
import { collectGitHub } from './collect/github.js';
import { collectIsolation } from './collect/isolation.js';
import { collectMachine } from './collect/machine.js';
import { collectPipeline } from './collect/pipeline.js';
import { collectProject } from './collect/project.js';
import { collectProtection } from './collect/protection.js';
import { withoutTokens } from './collect/secrets.js';
import { levelsOf } from './levels.js';
import { printable } from './printable.js';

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

export function audit({ root, home, machine = false, github = false }) {
  const project = new Project(root);
  const facts = lazyFacts({
    project: () => collectProject(project),
    git: () => collectGit(project.root),
    claude: () => collectClaude(project, machine ? home : null),
    isolation: () => collectIsolation(project, machine),
    pipeline: () => collectPipeline(project, machine ? home : null),
    protection: () => (machine && github ? collectProtection(project.root, home, facts.pipeline.branches) : null),
    looked: () => ({ machine, github: machine && github }),
    machine: () => (machine ? collectMachine(home, project.root) : null),
    github: () => (machine && github ? collectGitHub(home) : null),
  });
  const results = [...security, ...isolation, ...rest].map(({ run, ...check }) => {
    let result;
    try {
      result = run(facts);
    } catch (error) {
      result = { status: 'not checked', found: [], note: error instanceof NotCollected ? `Could not read this part: ${error.message}.` : 'The check itself broke.' };
    }
    return { ...check, status: result.status, found: result.found.map(outgoing), note: result.note ? outgoing(result.note) : null };
  });
  return {
    schemaVersion: SCHEMA_VERSION,
    looked: { project: true, machine, github: machine && github },
    levels: Object.fromEntries(DIRECTIONS.map((direction) => [direction, levelsOf(results.filter((r) => r.direction === direction))])),
    results,
  };
}
