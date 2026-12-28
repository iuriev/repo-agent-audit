# Instructions for an agent that works on repo-agent-audit

A scanner and a Claude Code plugin that show what an AI coding agent could break in a project.
The rules it never breaks, and every check, are in `docs/spec.md`: read it before you change a check.

## Set up and test

- Node 22 or newer. There are no dependencies and nothing to install or build.
- Tests: `node --test`. All of them must pass before a commit.
- One scan: `node src/cli.js <folder> [--machine] [--github] [--json]`. `node src/cli.js --help` lists the options.

## Where things are

- `src/collect/` reads facts (files, git, GitHub, the machine, session logs). `src/checks/` judges them.
- `src/levels.js` counts levels, `src/questions.js` holds the few questions that are left, `src/report.js` prints.
- `skills/audit/SKILL.md` is what the plugin does with the scanner. `agents/` holds the agent that reads code.
- A change of behaviour goes with a test in `test/` and with `docs/spec.md`, and with `README.md` when an option changes.

## How a check is made

- The scanner decides. A question to the owner is the last resort: an answer is not evidence.
- What cannot be seen is "yours to check" with an exact step and a full `https://` address. It is never shown as fine.
- Tell a threat from a trifle. A trace of the past, or a weak signal, is a note and not a failure.
- A check fails only on what was seen. Every finding names its place.

## Never

- Never add a dependency.
- Never write anything: not into the scanned project, the settings or the home folder. A report goes to standard output.
- Never print, store or pass on the value of a secret, masked or not. Only its name, file and line.
- Never run the code or the package scripts of a scanned project. Call `git` only through the wrapper in `src/collect/git.js`.
- Never send anything off the machine without the option for it (`--github`, `--try-keys`, `--try-write`).
- Never send GitHub a request that can change something.
- Never commit or push unless the owner asked. A push to `main` is what every installed plugin gets on its next update.
- Never create a branch, a tag or a release unless the owner asked.
