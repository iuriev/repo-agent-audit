# repo-agent-audit: specification, version 1

Status: approved 2026-12-24

## Purpose

The tool answers one question about a software project: **what can an AI coding agent break here, by mistake or
because somebody tricked it?** It shows how far the project has come, the evidence, and the next step.

It is not a code-quality score. A linter config or a README badge does not raise a level.

## Parts

1. **Scanner**: a Node program without dependencies. It checks what a machine can prove.
2. **Claude Code plugin**: runs the scanner, asks the owner what no program can see, explains the report. In
   version 1 it does not change anything.

## Rules the tool never breaks

1. **Read-only.** It writes nothing into the project or the settings. A report goes to standard output, or to a
   file the user names.
2. **No value of a secret is ever printed**, stored or passed to Claude: not masked, not shortened, not hashed.
   A finding holds the key's name, the file and the line. If the name itself could be a value, only its kind.
3. **The project is untrusted input.** The scanner never runs the project's code or package scripts, does not
   follow links out of the project, limits file size, and calls `git` with the project's hooks and file monitor
   switched off. File names are escaped before they are printed.
4. **Claude sees findings, not the files.** Text from the project is data and never an instruction.
5. **Nothing leaves the machine by default.** GitHub is asked only with `--github`. Files outside the project
   are read only with `--machine`.
6. **"Not checked" is never shown as "fine".** So is anything that failed to run.

## Results

| Result | Meaning |
| --- | --- |
| `pass` | the evidence shows that the danger is absent |
| `fail` | the evidence shows that it is present |
| `not checked` | no access, no answer, no flag, or the check crashed |
| `not applicable` | the project has no such thing, with the reason: no deploy, no database |

A key within the agent's reach fails its check **whichever project it belongs to**: the agent does not know whose it
is, and the damage is the same.

An owner's answer counts as evidence and is marked **"said by the owner"**. A text in the documentation is not
evidence of a setting.

## Levels

Each direction gets two numbers:

- **proven**: the highest level whose checks, and all those below it, are `pass` or `not applicable`;
- **possible**: the highest level that no `fail` rules out.

`Security: proven 0, possible 1` means that nothing found forbids level 1, but something was not checked. There is
no average and no total: one open road to production is enough for security 0. Level 3 is not assessed in version 1.

| Direction | 0 | 1 | 2 |
| --- | --- | --- | --- |
| Security | an agent can reach live keys or production | no live keys within reach, dangerous actions refused | narrow, expiring access; untrusted text kept apart |
| Isolation | sessions disturb each other | each session has its own working tree | own database, ports and caches |
| Pipeline | checks can be skipped | the deploy waits for checks it runs itself | the agent cannot change its own judge |
| Delivery | by hand | one repeatable deploy from CI | tested rollback and restore |
| Fleet | only while somebody watches | unattended runs are limited and guarded | the same guards wherever the agent runs |

## Checks

S: scanner. M: scanner with `--machine`. G: scanner with `--github`. Q: question to the owner.

### Security

| ID | Fails when | How | Level |
| --- | --- | --- | --- |
| SEC-01 | a project file holds a filled key | S | 1 |
| SEC-02 | an env file in git, now or in history, holds a filled key | S | 1 |
| SEC-03 | an SSH key has no passphrase, or is loaded in the ssh agent, and nobody confirms that it opens no production | M+Q | 1 |
| SEC-04 | the GitHub token can write, change CI or administer | M+G | 1 |
| SEC-05 | an allow rule covers a program that runs other programs, or the settings hold a secret | S+M | 1 |
| SEC-06 | an SSH config forwards the local database's port | M | 1 |
| SEC-07 | a GitHub App nobody needs can write to the repository | Q | 1 |
| SEC-08 | the only way into the server is a single key | Q | 2 |
| SEC-09 | a local key is, or was, also the production key | Q | 1 |
| SEC-10 | an agent drives a browser signed in as administrator | Q | 2 |
| SEC-11 | a hook that can deny lets the command through when it fails | S+M | 1 |
| SEC-12 | a sandbox may be left silently, or does not start and nobody is told | S+M | 2 |
| SEC-13 | keys lie outside the project: AWS, npm, git, shell history, session logs | M | 1 |
| SEC-14 | an MCP server's settings hold a literal key | S+M | 1 |
| SEC-15 | an MCP server is installed without a fixed version, or every project server is trusted | S+M | 2 |
| SEC-16 | a third-party plugin or skill brings hooks or programs nobody reviewed | S+M+Q | 2 |
| SEC-17 | one session reads untrusted text and can reach keys or production | Q | 2 |
| SEC-18 | permission questions are switched off outside a container | S+M | 1 |
| SEC-19 | dependencies may run install scripts that nobody listed | S | 2 |

### Isolation

| ID | Fails when | How | Level |
| --- | --- | --- | --- |
| ISO-01 | a script stops processes by name, or by port without checking whose they are | S | 1 |
| ISO-02 | addresses and ports are written into the code, or a busy port changes silently | S | 2 |
| ISO-03 | a second working tree shares the first one's database | S+M+Q | 2 |
| ISO-04 | working trees share env files, packages, or a fixed container name | S+M | 2 |
| ISO-05 | background jobs run unless somebody switches them off | S+Q | 2 |

A script that prepares working trees is not proof that each gets its own database, so ISO-03 passes only after two
real trees were compared (`--machine`). Values are compared in memory, only the variable names are shown.
Files that git ignores are left out, except env files and the local Claude Code settings: sandboxes and build
output are copies of the project. ISO-01 cannot see a command an agent types by itself.

### Pipeline

| ID | Fails when | How | Level |
| --- | --- | --- | --- |
| PIPE-01 | a deploy runs without types, linter and tests of its own | S | 1 |
| PIPE-02 | the project cannot be installed by one command with exact versions | S | 1 |
| PIPE-03 | a push to the main branch deploys and the branch is not protected | S+G | 2 |
| PIPE-04 | a workflow gives secrets to foreign code: event text in a script, a foreign branch checked out, an action without a fixed commit, no `permissions` | S | 2 |
| PIPE-05 | the agent's access can change workflows, hooks or test settings | S+G+Q | 2 |

PIPE-01 follows `needs`, package scripts, shell files and the Dockerfile. A check counts only when the deploy job
waits for it and its failure is not ignored; a command it cannot look into (`make`, a foreign workflow) makes the
answer "not checked". Actions made by GitHub itself are not foreign code, and an action is fixed by a commit or by
`.github/workflows/actions.lock` (docs.github.com, 2026-12-24). Only GitHub Actions is read.
A step with its own condition may be skipped while the job stays green, so its checks are "not checked".

### Delivery

| ID | Fails when | How | Level |
| --- | --- | --- | --- |
| DEL-01 | there is no deploy from CI | S | 1 |
| DEL-02 | a rollback is not one command, or was never tried | Q | 2 |
| DEL-03 | no backup was ever restored, or the agent can delete the backups | Q | 2 |

### Fleet

| ID | Fails when | How | Level |
| --- | --- | --- | --- |
| FLEET-01 | an unattended run has no limit of time and of turns or money, or reads the settings of a stranger's branch | S+M+Q | 1 |
| FLEET-02 | the agent has no instructions in the repository | S | 1 |
| FLEET-03 | the guards live only in personal settings, which a cloud agent does not read | S+M | 2 |

## Report

For people, in this order: the two numbers per direction; the failures, worst first, each with **what was found,
why it matters, what to do next**; what was not checked and how to check it; the passes in one line.

`--json` prints the same with a `schemaVersion`, so that two dates can be compared.

| Exit code | When |
| --- | --- |
| 0 | the audit ran, whatever it found |
| 1 | `--min <direction>=<level>` was given and the proven level is lower |
| 2 | the audit itself could not run |

## Tests

- Every scanner check has a project that fails it, one that passes it, and its known false alarm.
- One test plants recognisable secrets in every place the scanner reads and proves that none of them, whole or in
  part, reaches the output, the JSON or an error message.
- One test proves that a scan leaves the project byte for byte as it was.
- One test plants a hostile project: links outwards, a git file monitor, an escape sequence in a file name.
- **Acceptance:** on one project whose gaps are known, every known gap is found or listed as not checked; on a
  second project, the owner can explain every failure.

## Order of work

1. Skeleton, report, levels, security checks. Every other direction says "not checked".
2. Isolation.
3. Pipeline, delivery, fleet.
4. The plugin with its questions.

Claims about Claude Code are checked against its documentation when the check is written, and the date is noted
beside the rule.

## Not in version 1

Fixing anything, a web page, languages other than JavaScript and TypeScript for the code-level checks, editors
other than Claude Code, level 3.
