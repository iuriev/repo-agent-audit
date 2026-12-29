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
good answer: the report then names the step that makes it known. Nothing is kept: the next run asks and reads again, and judges the project anew.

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
| `--try-write` | with `--github`: learns whether a token that names no rights (a fine-grained one) may write to this repository. Each such token of `gh` and of the environment asks GitHub to make a commit out of nothing. Nothing can come of it: a token that only reads is refused at once, one that may write is told that the commit is empty. A token goes only to GitHub |
| `--cloud-tasks FILE` | with `--machine`: the list of scheduled tasks of your Claude account, as the tool `RemoteTrigger` of Claude Code gives it. The plugin fetches it itself; only a task that can work in this project is named |
| `--try-keys` | with `--machine`, before the scan: asks the service that issued each key found in your histories whether it still works. A key goes only to its own service. `--help` lists the kinds of keys it can ask about |
| `--json` | the result for a program |
| `--brief` | the same in short, for an agent |
| `--answer SEC-07=needed@1a2b3c4d` | an answer for this scan. The report shows the text to copy; add it and scan again |
| `--reading ISO-05=everywhere@1a2b3c4d:src/jobs.js:12` | what an agent read in the code. Two have to agree |
| `--trait SEC-16=sends-out:plugin:a@b/x.sh:12` | with `--reading`: something worth knowing that an agent saw |
| `--tried 1a2b3c4d=dead` | what `--try-keys` found in an earlier scan of this run, so that no key is sent twice |
| `--min security=1` | exit code 1 when the proven level is lower |

## What it promises

- It writes nothing: not into the project, not into the settings, not into your home folder.
- It remembers nothing. Every run starts from nothing and is not compared with an earlier one.
- It never prints the value of a key: not masked, not shortened, not hashed. You see the name, the file and the line.
- It runs no code of the project and follows no links out of it.
- "Not checked" is never shown as "fine".

Each promise has a test in [`test/promises.test.js`](test/promises.test.js).

## Read the result

`security  proven 0, possible 1` means: nothing found rules out level 1, but something was not checked. There is no
average. One open road to production is enough for 0.

An answer of yours is marked "said by the owner". It counts for the scan it is given to and for no other. It fills a
gap and never turns a failure into a pass.

## What it cannot see

- In a folder that holds several repositories each of them is read, but the session logs are only those of the outer
  folder. Sessions that were started within one of them show in an audit of that folder.
- A key of an unknown format written into code. In env files, settings, shell profiles and PHP settings files
  (`wp-config.php`) it is found by its name.
- A dump of a database lying in the project: it may hold users and their passwords, and is not reported.
- Folders of downloaded or generated files: `node_modules`, `.next`, `.nuxt`, `.cache`, `.turbo`, `coverage`, `venv`.
- What a key opens, and whether it still works, except for the kinds that `--try-keys` can ask about.
- Settings managed by your company, and tunnels opened by hand.
- Whether two agents that agree are right: they can make the same mistake. The report names the lines, so look at them.
- A key without a known form and without a telling name, when it also looks like an ordinary word.
- Which GitHub Apps may write to the repository, a second way into your server, whether a backup was ever restored,
  and agents that run somewhere else. The report lists these as yours to check, with the page or the step for each.
  They count for no level.
- Whether your answers are true. The report repeats each of them: read them there.

## Licence

MIT
