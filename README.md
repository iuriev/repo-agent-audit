# repo-agent-audit

**What could an AI coding agent break in your project, by mistake or because somebody tricked it?**

This tool looks at a project and at the machine the agent runs on. It shows the evidence, why it matters and the
next step. It changes nothing.

> Early version. All 35 checks of [the specification](docs/spec.md) work. Some of them only the owner can answer:
> these are reported as "not checked", with the question.

## Run it

Needs Node 22 or newer. There are no dependencies.

```sh
git clone https://github.com/iuriev/repo-agent-audit.git
node repo-agent-audit/src/cli.js path/to/project --machine --github
```

| Option | What it adds |
| --- | --- |
| (none) | reads only the project folder |
| `--machine` | your own files outside it: SSH keys, saved sign-ins, shell history, Claude Code settings and session logs. Also compares the env files of the project's other git working trees |
| `--github` | with `--machine`: asks the `gh` program what its access allows and how the branch that deploys is protected. The only step that uses the network |
| `--json` | the result for a program |
| `--min security=1` | exit code 1 when the proven level is lower |

## What it promises

- It writes nothing.
- It never prints the value of a key: not masked, not shortened, not hashed. You see the name, the file and the line.
- It runs no code of the project and follows no links out of it.
- "Not checked" is never shown as "fine".

Each promise has a test in [`test/promises.test.js`](test/promises.test.js).

## Read the result

`security  proven 0, possible 1` means: nothing found rules out level 1, but something was not checked. There is no
average. One open road to production is enough for 0.

## What it cannot see

- A key of an unknown format written into code. In env files, settings and shell profiles it is found by its name.
- Folders of downloaded or generated files: `node_modules`, `.next`, `.nuxt`, `.cache`, `.turbo`, `coverage`, `venv`.
- Whether a key still works, and what it opens.
- Settings managed by your company, and tunnels opened by hand.
- Five checks always need an answer that only you have, and three more sometimes do. A later version will ask.

## Licence

MIT
