# repo-agent-audit

**What could an AI coding agent break in your project, by mistake or because somebody tricked it?**

This tool looks at a project and at the machine the agent runs on. It shows the evidence, why it matters and the
next step. It changes nothing.

> Early version. All 35 checks of [the specification](docs/spec.md) work, and the plugin explains the result.

## Use it in Claude Code

Needs Node 22 or newer.

```sh
claude plugin marketplace add iuriev/repo-agent-audit
claude plugin install repo-agent-audit@repo-agent-audit
```

Then type `/repo-agent-audit:audit` in a session. The scanner looks first. If it finds old keys in your histories whose
service can tell whether they still work, you are asked before anything is sent. Where code can settle a question, two agents
read it without knowing of each other, and only what both find, with a file and a line, counts. You are
asked only what neither can see, and only what you can answer at once or after a look at one page. "I do not know" is a
good answer: the report then names the step that makes it known. A reading is saved and used again, so the same project gets the same result.

The reading agents have no commands and no network. They cannot open env files or key files, and lines that may hold a
key are hidden from them.

## Run it without Claude

There are no dependencies.

```sh
git clone https://github.com/iuriev/repo-agent-audit.git
node repo-agent-audit/src/cli.js path/to/project --machine --github
```

| Option | What it adds |
| --- | --- |
| (none) | reads only the project folder |
| `--machine` | your own files outside it: SSH keys, saved sign-ins, shell history, Claude Code settings and session logs. Also compares the env files of the project's other git working trees |
| `--github` | with `--machine`: asks the `gh` program what its access allows and how the branch that deploys is protected. Uses the network |
| `--try-keys` | instead of scanning: asks the service that issued each key found in your histories whether it still works. A key goes only to its own service. `--help` lists the kinds of keys it can ask about |
| `--json` | the result for a program |
| `--brief` | the same in short, for an agent |
| `--answer SEC-07=needed@1a2b3c4d` | saves an answer instead of scanning. The report shows the text to copy |
| `--leave SEC-01@1a2b3c4d` | notes that you know a failure and leave it on purpose. It still fails. With the code of one of its lines (`--json`, `items`), only that line |
| `--reading ISO-05=everywhere@1a2b3c4d:src/jobs.js:12` | what an agent read in the code. Two have to agree |
| `--trait SEC-16=sends-out:plugin:a@b/x.sh:12` | with `--reading`: something worth knowing that an agent saw |
| `--forget SEC-07` | removes all of these |
| `--no-answers` | leaves out what you answered before |
| `--min security=1` | exit code 1 when the proven level is lower |

## What it promises

- It writes nothing into the project or the settings. Your answers are kept in `~/.config/repo-agent-audit`.
- It never prints the value of a key: not masked, not shortened, not hashed. You see the name, the file and the line.
- It runs no code of the project and follows no links out of it.
- "Not checked" is never shown as "fine".

Each promise has a test in [`test/promises.test.js`](test/promises.test.js).

## Read the result

`security  proven 0, possible 1` means: nothing found rules out level 1, but something was not checked. There is no
average. One open road to production is enough for 0.

An answer of yours is marked "said by the owner". It counts for 90 days, or until the scanner finds something else at
that place. It fills a gap and never turns a failure into a pass.

## What it cannot see

- A key of an unknown format written into code. In env files, settings, shell profiles and PHP settings files
  (`wp-config.php`) it is found by its name.
- A dump of a database lying in the project: it may hold users and their passwords, and is not reported.
- Folders of downloaded or generated files: `node_modules`, `.next`, `.nuxt`, `.cache`, `.turbo`, `coverage`, `venv`.
- What a key opens, and whether it still works, except for the kinds that `--try-keys` can ask about.
- Settings managed by your company, and tunnels opened by hand.
- Whether two agents that agree are right: they can make the same mistake. The report names the lines, so look at them.
- A key without a known form and without a telling name, when it also looks like an ordinary word.
- Whether your answers are true. An agent that runs as you could also write that file: read the answers in the report.

## Licence

MIT
