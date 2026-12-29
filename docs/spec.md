# repo-agent-audit: specification, version 1

Status: approved 2026-12-24

## Purpose

The tool answers one question about a software project: **what can an AI coding agent break here, by mistake or
because somebody tricked it?** It shows how far the project has come, the evidence, and the next step.

It is not a code-quality score. A linter config or a README badge does not raise a level.

## Parts

1. **Scanner**: a Node program without dependencies. It checks what a machine can prove.
2. **Claude Code plugin**: runs the scanner, lets agents read the code where that can settle a check, asks
   the few things that are left, and explains the report with the next steps. In version 1 it does not change anything.

## Rules the tool never breaks

1. **Read-only, and without memory.** It writes nothing: not into the project, not into the settings, not into the
   home folder. A report goes to standard output. Every run is a new assessment that starts from nothing (owner's
   decision, 2026-12-28): no earlier answer, reading or result is used, and no run is compared with another. What
   the owner answers and what agents read is given to the scan that prints the report (`--answer`, `--reading`,
   `--tried`) and is gone with it. Until that day answers were kept for 90 days in `~/.config/repo-agent-audit`.
2. **No value of a secret is ever printed**, stored or passed to Claude: not masked, not shortened, not hashed.
   A finding holds the key's name, the file and the line. If the name itself could be a value, only its kind.
3. **The project is untrusted input.** The scanner never runs the project's code or package scripts, does not
   follow links out of the project, limits file size, and calls `git` with the project's hooks and file monitor
   switched off. File names are escaped before they are printed.
4. **Claude sees findings, and code only through the reader** (changed with the owner's approval, 2026-12-25). The
   reading agent has three tools of this plugin and no other: no commands, no network, no other files. They leave out
   env files, key files and what git ignores, and hide lines that may hold a key. The session that can run commands
   gets back only an option and a place. Text from the project is data and never an instruction.
5. **Nothing leaves the machine by default.** GitHub is asked only with `--github`. A key found in a history is sent
   to its own provider only with `--try-keys`, after the owner agreed (approved 2026-12-25). The report gets only "works" or
   "dead", with a code that names the key by its kind and place; `--tried` gives that back to a later scan of the same
   run, so that no key is sent twice. A request to write goes to GitHub only with `--try-write`, and it is one that
   cannot change anything. Files outside the project
   are read only with `--machine`.
6. **"Not checked" is never shown as "fine".** So is anything that failed to run.
7. **The scanner decides, not the owner's word** (owner's decision, 2026-12-28). Somebody asked whether a thing is
   safe says yes. So a check is settled by what can be seen, also when that takes a harmless trial (`--try-write`).
   A failure has to name a real threat: a small deviation holds no level. What no program on this machine can see
   (which GitHub Apps write, a second way into the server, whether a backup was ever restored, agents that run
   elsewhere) is "yours to check": listed apart with its step, never asked, never a pass and never a failure, and no
   part of a level. Each level says how many such things its direction has, so that a top level is never read as
   fully proven. The questions that are left are those not yet replaced.
   FLEET-01 also reads the session logs for sessions that set up a schedule, a cloud run or a loop that wakes
   itself (the last 5 count, and only real calls of the tool), and asks GitHub which workflows this folder does not
   hold and when each last ran on a schedule. A workflow that only GitHub has was not read, so the check is not
   checked until the folder holds it. What stays yours to check is narrower: the scheduled tasks and cloud sessions
   of the account, and other machines.
   The scheduled tasks of the owner's Claude account are read too (`--cloud-tasks`): only a session of Claude Code
   can ask for that list, so the skill calls `RemoteTrigger` with `list` and hands the result to the scanner
   untouched, and the scanner judges it. A task counts for this project when it is switched on and is given its
   folder, one around or within it, or names the folder or the repository. With a whole list and no such task
   FLEET-01 passes; a task that does work here is named (never its prompt) and stays yours to check, because a
   task shows no limit of turns or money.
   Weight (owner's decision, 2026-12-28): a trifle is a note and holds no level. PIPE-04 counts missing
   `permissions` only for a workflow that holds a secret or that a stranger can start. SEC-19 does not count the
   install scripts of a short list of widely used tools (esbuild, lefthook and the like); a stolen release of one
   of them is not seen by it. SEC-08 does not apply when the project names no server and no hosting with a
   console, and then names no SSH key of the machine. SEC-18 says when the latest session without questions ended.
   A trait that agents name in a text of instructions (`.md`, `.txt`) is left out: a text runs nothing.
   PIPE-01 also fails on what GitHub shows: of the last 12 commits of the default branch that a hosting service
   built, some had a check of another program that ended red, so it deploys without waiting. The count is detail.
   The short report names what passed (title and note), so that the plugin can say what a level stands on.
   The report is written in the owner's language as a native writer would write it, not translated word for word.
   The report has four parts and says nothing twice (owner's decision, 2026-12-29): the state now, without advice;
   what is dangerous and how to mend it, with the level that each mending raises; what the scanner could not
   check, with what only the owner can see; what was checked and holds.
   What a mending brings is counted by the scanner, never worked out by the plugin: the short report gives each
   failure the level of its direction once it alone is mended, and each direction the level once all its failures
   are. SEC-18 says when the log of the latest session without questions was written minutes ago: that session
   is open now. The mode of a session is the one of its last record: one that ran without questions and was
   switched to another mode is a note and no failure (owner's decision, 2026-12-29).
   PIPE-03 and PIPE-05 speak of a paid plan only when GitHub answered that the plan has no protection.
   What is worth a look and holds no level (a key in the session logs, SEC-13) is listed apart in the short report,
   with its step, and not among what holds. DEL-03 names the section of a document that tries a restore and has the
   command for it; a restore over the live data is not such a section.
   DEL-01 reads on GitHub which hosting service left a check on the newest commit of the default branch: that is
   proof that it builds from git. DEL-02 passes when GitHub saw every rollback workflow end well after a start by
   hand; a rollback that is a script, or the one a hosting service keeps, is yours to check with its command.

## Several repositories in one folder

A folder may hold repositories of their own (owner's decision, 2026-12-29: a folder with 19 of them was called good,
although 13 deployed without checks, because only the outer git was asked). Every repository inside is read for the
checks that belong to a repository (`src/merge.js` names them), and the worst one counts. The other checks look at
the whole folder or at the machine and run once. The result says in which repositories a check fails, is open or
holds. A second working tree, a clone with the same address and a foreign program (`vendor`, `examples`, folders with a dot) are not read,
and the last two are named. Session logs are those of the outer folder: a session that was started within one of the
repositories is not seen, so an audit of that folder is needed for it. The repositories are read at the same time, each
in a thread. A direction to which no check applies is shown as ⚪, neither good nor bad. That no program was seen to use a key is no reason to delete it.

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

- The scanner knows the questions and what each answer means. Claude asks and passes the choice on.
- **A reading** is a third kind of evidence, marked "read in the code" and counted apart. Two agents get the same
  question without knowing of each other. Only when they choose the same option, each with a file and a line that
  exist, is it used. It counts for the scan it is given to, and only when it carries the code of what that scan finds.
- Where the owner and the reading differ, the worse one counts.
- What agents can read is not asked of the owner in the plugin (owner's decision, 2026-12-28): a word is no proof
  of what code does. When the two differ, a third agent reads; when no two agree, the check stays "not checked" and
  the report names the places they gave. The scanner alone, run by hand, still takes `--answer` for these.
- Agents read only for checks that code can settle: SEC-16, ISO-02, ISO-03, ISO-05, PIPE-01, PIPE-02, DEL-01. Whether a backup
  was restored is not in the code.
- For SEC-16 they read the installed plugins, which they see only by asking for them. They also name what is worth
  knowing and no failure, from a fixed list: that something is sent out, that a program runs at every message. A pass
  means that nothing dangerous was found, not that there is nothing.
- SEC-16 fails only when both agents name the same place (one file, at most 10 lines apart): the plugins are many, and
  two dangers seen by one agent each are not agreement. Places apart leave it "not checked" and are shown, each with
  its line. What cannot be told is `not-shown`, never "dangerous". A skill that runs its own package from the registry,
  also `npx -y name@latest`, is worth knowing and no failure (owner's decision, 2026-12-29).
- The report quotes the line that a reading rests on, as the reader shows it: one that may hold a key stays hidden.
- **Only easy questions** (approved after the owner's trials, 2026-12-25). What the scanner and the reading agents cannot
  see is asked, but only if the owner can answer at once or after a look at one page. SEC-09 and SEC-13 would need a
  good memory, so they are never asked. "I do not know" is a good answer: the report then names the step that makes it
  known.
- **A question names the thing**: the server (from `~/.ssh/config`, when the project logs in there by that name or by
  its address, with the key that those settings give it), the hosting that
  most files speak of, and for each local key the programs that use it. What has no known name is said to have none.
- An answer counts for the scan it is given to, and only when it carries the code of what that scan finds: an answer
  about another finding is not used, and the report says so.
- An answer fills a gap. It never turns a `fail` into a `pass`. A failure cannot be marked as "left on purpose"
  (removed 2026-12-28 with the saved answers: a note that lives for one report changes nothing in it). The report
  shows every failure, and the owner knows which ones they keep.
- The report begins with the result as one table: each direction with a colour mark for its level (red 0, yellow 1,
  green 2) and one sentence on why it stands there. It ends with what to do to raise each level, direction by
  direction, taken from the checks of the next level that failed or are open (owner's request after the first run
  without saved answers, 2026-12-28: the levels were there, but did not read as a result). Still no average and no
  total.
- The report explains itself: each direction as the question it answers, each level in words, and how to read
  "proven" and "possible" (changed 2026-12-26: a first reader did not know what the names and numbers meant).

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

S: scanner. M: scanner with `--machine`. G: scanner with `--github`. Q: question to the owner. Y: yours to check,
when nothing more can be seen: listed apart with its step, nobody is asked, and it is no part of a level.

### Security

| ID | Fails when | How | Level |
| --- | --- | --- | --- |
| SEC-01 | a file that git holds, held or would take holds a filled key | S | 1 |
| SEC-02 | an env file in git, now or in history, holds a filled key | S | 1 |
| SEC-03 | an SSH key has no passphrase, or is loaded in the ssh agent | M | 1 |
| SEC-04 | a GitHub login on this machine can write to this repository; GitHub is asked for the role of each | M+G+Q | 1 |
| SEC-05 | an allow rule covers a program that runs other programs, or the settings hold a secret | S+M | 1 |
| SEC-06 | an SSH config forwards the local database's port | M | 1 |
| SEC-07 | a GitHub App nobody needs can write to the repository | Y | 1 |
| SEC-08 | the only way into the server is a single key | M+Y | 2 |
| SEC-09 | a local key is, or was, also the production key | S+Y | 1 |
| SEC-10 | an agent opens administrator pages in the owner's browser | M+Q | 2 |
| SEC-11 | a hook that can deny lets the command through when it fails | S+M+Q | 1 |
| SEC-12 | no sandbox outside a container; or one that may be left silently, or does not start and nobody is told | S+M | 2 |
| SEC-13 | keys lie outside the project: AWS, npm, git, shell history, session logs | M+Q | 1 |
| SEC-14 | an MCP server's settings hold a literal key | S+M | 1 |
| SEC-15 | an MCP server is installed without a fixed version, or every project server is trusted | S+M | 2 |
| SEC-16 | a plugin or skill does something dangerous | S+M+Q | 2 |
| SEC-17 | a session, which can always read untrusted text, can reach keys or production | M | 2 |
| SEC-18 | permission questions are switched off outside a container | S+M | 1 |
| SEC-19 | dependencies may run install scripts that nobody listed | S | 2 |

Session logs of Claude Code (`--machine`) can prove a failure of SEC-12, SEC-17 and SEC-18: which sessions of this
project read the web or mail, and which ran without permission questions. Only the last 5 sessions count, so that
somebody who has mended a habit is not judged by last month. When none of them ran without questions, SEC-18
passes, and nobody is asked: that the warning of the mode was accepted once starts nothing, it is only noted. SEC-12 and SEC-17 ask
nobody (owner's decision, 2026-12-28): the question "where do agents run that read text from outside" was answered
"nowhere" by people whose agents search the web daily, and an answer is no proof. A sandbox that is off is no
failure by itself, so that a small thing does not hold a level (owner's decision, the same day): SEC-12 fails only
when the last sessions are seen to read text from outside and the scan does not run in a container (Docker or
Podman; a virtual machine cannot be told from a computer). With logs that show no such reading it does not apply,
and without any logs it stays not checked. SEC-17 fails when a key lies within reach of a
session (in the project, a saved sign-in, a shell profile, an SSH key without a passphrase) and passes when none does. SEC-18 also reads the scheduled tasks of the machine (launchd, cron), and FLEET-01 does too: only a task that
names the folder of this project, written whole, from the home folder or through a link, or in a script that the task
starts. A task for another folder belongs to another project and is not shown (owner's decision, 2026-12-28: a
nightly task of one project stood in the report of another). For SEC-13 the day and the folder in which a key
was seen are shown; the folder is not proof of whose key it is. What a session log holds never holds a level (owner's
decision, 2026-12-28): such a log keeps all that an agent read and printed, and on that day it held security at 0
three times for nothing: the generated secret of a removed working tree, a constant named `KEY`, and four letters
inside a pasted picture. It is named in a note as worth a look: tokens of a provider's form and values that are in
an env file of the project now are said to be seen, any other name only named. A token inside a long run of letters
(a picture or an archive written as text) is no token anywhere. What the owner typed into a shell or a prompt is
still taken at its word.

SEC-10 fails when an agent opened a known administrator page (GitHub settings, hosting, payments) in the owner's own
Chrome in the last 5 sessions, and passes when none of 5 did. Any other page is no finding. Another version or commit
of a plugin has to be read again (SEC-16). The installed copy that the scan itself runs from is named and not asked
about: whoever runs it has trusted it already, and each of its updates repeated the question in every project
(2026-12-28). A copy of the same plugin installed elsewhere is asked about like any other.

SEC-09 compares names: a local key is of interest when the deploy takes a key of that name from the secrets of GitHub,
or when a list of production keys kept in the project (`.env.production.example`) has it. A deploy that takes from
GitHub only what opens the server keeps its keys there: then nothing is known, and the check does not pass (changed
2026-12-26 after the first run on a second project, where it passed wrongly).

SEC-01 and where a key lies (owner's decision, 2026-12-28: "these are dev keys", and a small thing must not hold a
level): a key in a file that git ignores and never held, on any branch, cannot leave through git, so it does not
fail level 1. SEC-01 names it and passes; SEC-17 at level 2 weighs that a session can read it. Whether such a local
key is the key of production (SEC-09) cannot be seen from here and is yours to check. `.dev.vars` of wrangler is an
env file like `.env`, its history and its example are read the same way.

SEC-01 also reads `define()` lines of PHP settings files such as `wp-config.php`, not their samples. A key inside a
copied program (`wp-content/plugins`, `vendor`) still fails, and the report says that it may be its author's.

SEC-04: a sign-in that GitHub shows no such repository cannot write to it. This is known only of the sign-in that
asked; for any other account the report says who asked and that its role stays unknown. A wide token fails only when
GitHub names the role of its account here as write or admin; an unknown role is a question with the page that
settles it (owner's decision, 2026-12-26: the account was not a collaborator, and the failure was false).
When the sign-in that asked is shown no such repository, PIPE-03, PIPE-05 and DEL-02 say what to do with it: a
token that names no scopes is taken for a fine-grained one, which is shown only the repositories chosen for it, and
the page that adds one is named; any other account signed in to `gh` is given with its `gh auth switch --user`, and
with none `gh auth login` (2026-12-28).
`--try-write` (2026-12-28, the owner asked why the plugin cannot see this itself): a fine-grained token tells nobody
what it may do, and GitHub shows the role of its account, not the rights of the token. So each token that names no
scopes, of every sign-in of `gh` and of the environment, asks GitHub to make a commit without a tree. 403 "not
accessible by personal access token" means that it cannot write (seen), 422 that it can (expected, not yet seen with
a real token), 404 that it is not shown the repository, when another sign-in is. Anything else is no answer, and the
question to the owner stays. The saved token of a sign-in is asked from `gh`, kept in memory and given only to `gh`.
It tells of the code alone: a token may still change settings, secrets or runs of workflows.
`--try-keys` knows Telegram and PostHog. The plugin speaks of it only after a scan that found such a key, and names
what was found: somebody without these keys is never asked about them (changed 2026-12-26). 401 means dead, 200 and 403 mean that the key works, anything else is no
answer. The name of an AWS key without its secret near it is no key.

Counts and dates are a separate `detail` of a finding. An answer does not depend on them: they change by themselves.

### Isolation

| ID | Fails when | How | Level |
| --- | --- | --- | --- |
| ISO-01 | a script stops processes by name, or by port without checking whose they are | S | 1 |
| ISO-02 | addresses and ports are written into the code, or a busy port changes silently | S+Q | 2 |
| ISO-03 | a second working tree shares the first one's database | S+M+Q | 2 |
| ISO-04 | working trees share env files, packages, or a fixed container name | S+M | 2 |
| ISO-05 | background jobs run unless somebody switches them off | S+Q | 2 |

A script that prepares working trees is not proof that each gets its own database, so ISO-03 passes only after two
real trees were compared (`--machine`), or after two agents followed that script to the database it makes. The owner is
not asked (owner's decision, 2026-12-29). Values are compared in memory, only the variable names are shown.
Files that git ignores are left out, except env files and the local Claude Code settings: sandboxes and build
output are copies of the project. ISO-01 cannot see a command an agent types by itself.
A name looked up inside a container (`docker exec`, `docker compose exec`, `podman exec`, `kubectl exec`) matches only
the processes of that container, so ISO-01 does not count it. Two agents that share one container are not seen here.

### Pipeline

| ID | Fails when | How | Level |
| --- | --- | --- | --- |
| PIPE-01 | a deploy runs without types, linter and tests of its own | S+Q | 1 |
| PIPE-02 | the project cannot be installed by one command with exact versions | S+Q | 1 |
| PIPE-03 | a push to the main branch deploys and the branch is not protected | S+G+Q | 2 |
| PIPE-04 | a workflow gives secrets to foreign code: event text in a script, a foreign branch checked out, an action without a fixed commit, no `permissions` | S | 2 |
| PIPE-05 | the agent's access can change workflows, hooks or test settings | S+G+Q | 2 |

PIPE-01 follows `needs`, package scripts, shell files and the Dockerfile. A check counts only when the deploy job
waits for it and its failure is not ignored; a command it cannot look into (`make`, a foreign workflow) makes the
answer "not checked". Actions made by GitHub itself are not foreign code, and an action is fixed by a commit or by
`.github/workflows/actions.lock` (docs.github.com, 2026-12-24). Only GitHub Actions is read.
A step with its own condition may be skipped while the job stays green, so its checks are "not checked".
A rollback is not a deploy: a workflow named for a rollback that only `workflow_dispatch` starts, that uses no action
and takes no code (`git clone`, `docker build`) brings nothing new, so no checks are asked of it. Started by a push
or a schedule, or with a checkout, it is judged as a deploy.

### Delivery

| ID | Fails when | How | Level |
| --- | --- | --- | --- |
| DEL-01 | there is no deploy from CI | S+Q | 1 |
| DEL-02 | a rollback is not one command, or was never tried | S+G+Y | 2 |
| DEL-03 | no backup was ever restored, or the agent can delete the backups | S+M+Y | 2 |

DEL-02 fails when there is a deploy and nothing in the workflows, scripts and file names is a rollback, or when
GitHub knows no successful run of it started by hand. A successful run is shown with its date and is still a question:
the run does not tell what it did.

DEL-03 fails when a key on this machine opens the place that the backup scripts name (rclone, S3): an agent could
delete the copies. Only the test of bringing one back is left to the owner.

### Fleet

| ID | Fails when | How | Level |
| --- | --- | --- | --- |
| FLEET-01 | an unattended run has no limit of time and of turns or money, or reads the settings of a stranger's branch | S+M+Y | 1 |
| FLEET-02 | the agent has no instructions in the repository | S | 1 |
| FLEET-03 | the guards live only in personal settings, which a cloud agent does not read | S+M | 2 |

FLEET-03: a guard in `settings.local.json` belongs to the project and must be shared. One in `~/.claude` is for every
project of the owner: it is mentioned and does not fail the check.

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
