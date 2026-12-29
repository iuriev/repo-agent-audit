import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parseCloudTasks } from '../src/collect/cloud.js';
import { Sessions } from '../src/collect/sessions.js';
import { bait, check, world } from './helpers.js';

const mode = (name) => JSON.stringify({ type: 'user', permissionMode: name });
const tool = (name, input = {}) => JSON.stringify({ message: { content: [{ type: 'tool_use', id: 'x', name, input }] } });
const logs = (dirs, files) => {
  for (const [name, lines] of Object.entries(files)) {
    const path = join(dirs.home, '.claude/projects', realpathSync(dirs.root).replace(/[^a-zA-Z0-9]/g, '-'), name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${lines.join('\n')}\n`);
  }
};
const facts = (...lines) => {
  const sessions = new Sessions();
  sessions.read('a.jsonl', lines.join('\n'));
  return sessions.facts();
};

test('foreign text is told from the project’s own pages', () => {
  assert.deepEqual(facts(tool('WebFetch', { url: 'https://example.org/a' })).kinds, ['web pages']);
  assert.deepEqual(facts(tool('mcp__browser__navigate', { tabId: 1, url: 'example.org' })).kinds, ['web pages']);
  assert.deepEqual(facts(tool('mcp__browser__navigate_page', { type: 'url', url: 'http://localhost:5173/a' })).kinds, []);
  assert.deepEqual(facts(tool('WebSearch', { query: 'x' }), tool('mcp__a_Gmail__get_thread', { id: 1 })).kinds, ['mail', 'web search']);
  assert.deepEqual(facts(tool('Bash', { command: 'ls' }), tool('mcp__a_Gmail__create_draft')).kinds, []);
});

test('a log that only quotes another log proves nothing', () => {
  const quoted = JSON.stringify({ type: 'user', message: { content: [mode('bypassPermissions'), tool('WebFetch', { url: 'https://example.org' })].join('\n') } });
  assert.deepEqual(facts(quoted), { total: 0, withoutQuestions: 0, withoutQuestionsLast: 0, switchedBack: 0, admin: 0, adminPages: [], foreign: 0, kinds: [], setUp: 0, setUpKinds: [] });
});

test('SEC-18 is proven by the logs, and a helper is a part of its session', (t) => {
  const dirs = world(t);
  logs(dirs, { 'a.jsonl': [mode('bypassPermissions')], 'a/subagents/b.jsonl': [tool('WebFetch', { url: 'https://example.org' })], 'c.jsonl': [mode('auto')] });
  const result = check('SEC-18', dirs);
  assert.equal(result.status, 'fail');
  assert.match(result.detail[0], /^1 of the last 2 sessions, the latest was still written on \d{4}-\d\d-\d\d at \d\d:\d\d: it is a session that is open now$/);
  logs(dirs, { 'd.jsonl': [mode('bypassPermissions')] });
  const later = check('SEC-18', dirs);
  assert.notDeepEqual(later.detail, result.detail);
  assert.equal(later.evidence, result.evidence, 'one more session is not another finding');
});

test('SEC-18: a session that was switched to another mode is a note, and the last record decides', (t) => {
  const at = (...modes) => {
    const dirs = world(t);
    logs(dirs, { 'a.jsonl': modes.map(mode), 'a/subagents/b.jsonl': [mode('bypassPermissions')] });
    return check('SEC-18', dirs);
  };
  assert.deepEqual([at('bypassPermissions', 'auto').status, at('auto', 'bypassPermissions').status], ['pass', 'fail']);
  assert.match(at('bypassPermissions', 'auto').note, /1 of them ran in it earlier and was switched to another mode since$/);
});

test('only the last five sessions count, so a mended habit shows', (t) => {
  const dirs = world(t, { home: { '.claude/settings.json': { skipDangerousModePermissionPrompt: true } } });
  const log = (name, day, line) => {
    logs(dirs, { [name]: [line] });
    const path = join(dirs.home, '.claude/projects', realpathSync(dirs.root).replace(/[^a-zA-Z0-9]/g, '-'), name);
    utimesSync(path, day * 86_400, day * 86_400);
  };
  for (const day of [1, 2, 3]) log(`old${day}.jsonl`, day, mode('bypassPermissions'));
  for (const day of [11, 12, 13, 14]) log(`new${day}.jsonl`, day, mode('auto'));
  assert.equal(check('SEC-18', dirs).status, 'fail');
  assert.match(check('SEC-18', dirs).detail[0], /^1 of the last 5 sessions, the latest ended on 1970-01-0\d at /);
  log('new15.jsonl', 15, mode('auto'));
  assert.equal(check('SEC-18', dirs).status, 'pass');
});

test('SEC-18: a scheduled task without questions', (t) => {
  const task = (words) => world(t, { home: { 'Library/LaunchAgents/a.plist': `<string>cd {PROJECT} && claude -p work ${words}</string>` } });
  assert.equal(check('SEC-18', task('--dangerously-skip-permissions')).status, 'fail');
  assert.equal(check('SEC-18', task('--permission-mode auto')).status, 'pass');
});

test('SEC-12 and SEC-17 ask nobody: a sandbox that is off fails only where sessions read foreign text', (t) => {
  const dirs = world(t);
  assert.deepEqual(['SEC-12', 'SEC-17'].map((id) => check(id, dirs).status), ['not checked', 'pass']);
  logs(dirs, { 'a.jsonl': [mode('auto')] });
  assert.deepEqual([check('SEC-12', dirs).status, check('SEC-12', dirs).note], ['not applicable', 'the sandbox is off, and the last 1 session read no text from outside']);
  logs(dirs, { 'b.jsonl': [mode('auto'), tool('WebSearch', { query: 'x' })] });
  assert.deepEqual(['SEC-12', 'SEC-17'].map((id) => check(id, dirs).status), ['fail', 'pass']);
  assert.deepEqual(check('SEC-12', dirs).found, ['the sandbox is off', 'sessions on this machine read text from outside']);
  writeFileSync(join(dirs.root, '.env'), `API_KEY=${bait.plain('one')}\n`);
  assert.deepEqual([check('SEC-17', dirs).status, check('SEC-17', dirs).found[1]], ['fail', 'the same sessions could read keys in the project']);
});

test('SEC-10: only pages of an administrator count, and no other address is printed', (t) => {
  const dirs = world(t);
  const chrome = (url) => tool('mcp__claude-in-chrome__navigate', { tabId: 1, url });
  assert.equal(check('SEC-10', dirs).status, 'not checked');
  for (const n of [1, 2, 3, 4]) logs(dirs, { [`${n}.jsonl`]: [mode('auto'), chrome('https://weather.example.org/kyiv'), chrome('https://github.com/a/settings-lib'), tool('mcp__other__navigate', { url: 'https://dash.cloudflare.com/' })] });
  logs(dirs, { '5.jsonl': [mode('auto')] });
  assert.equal(check('SEC-10', dirs).status, 'pass');
  logs(dirs, { '5.jsonl': [chrome('github.com/acme/shop/settings/secrets'), chrome('https://dash.cloudflare.com/private-name')] });
  const result = check('SEC-10', dirs);
  assert.deepEqual([result.status, result.detail], ['fail', ['1 of the last 5 sessions: Cloudflare, GitHub settings']]);
  assert.doesNotMatch(JSON.stringify(result), /private-name|weather/);
});

test('SEC-09 names the keys, or does not ask', (t) => {
  assert.equal(check('SEC-09', world(t)).status, 'not applicable');
  assert.deepEqual(check('SEC-09', world(t, { project: { '.env': `API_KEY=${bait.plain('one')}\n` } })).found, ['API_KEY']);
});

const unknown = (where) => `No program of this project uses that name. Only if ${where} still runs with it, give it a new value there; more is not known`;
test('SEC-13: what a session log holds is named and never holds a level', (t) => {
  const [used, gone] = [bait.plain('used'), bait.plain('gone')];
  const at = (project, ...lines) => {
    const dirs = world(t, { project });
    logs(dirs, { 'a.jsonl': lines.map((text) => JSON.stringify({ text, timestamp: '2026-12-27T10:00:00Z' })) });
    return check('SEC-13', dirs);
  };
  const faint = at({}, `AUTH_SECRET=${gone}`, "const KEY = 'agent-gate-session-v2';");
  assert.deepEqual([faint.status, faint.found], ['pass', []]);
  assert.match(faint.note, /^Worth a look, and holding no level: the session logs of this project name AUTH_SECRET with a value that is in no env file/);
  assert.deepEqual([faint.look.seen, /production first/.test(faint.look.step)], [['AUTH_SECRET  last seen on 2026-12-27'], true]);
  const live = at({ 'proxy/.env': `AUTH_SECRET=${used}\n` }, `AUTH_SECRET=${used}`, `OTHER_SECRET=${gone}`);
  assert.deepEqual([live.status, live.found], ['pass', []]);
  assert.match(live.note, /show AUTH_SECRET, and name OTHER_SECRET with a value/);
  const token = at({}, `x ${bait.github('token')} y`);
  assert.deepEqual([token.status, token.canTry], ['pass', []]);
  assert.match(token.note, /show a GitHub token\. A log keeps/);
  const picture = `${'iVBORw0KGgoAAAANSUhEUgAA'.repeat(40)}${['AI', 'za', bait.plain('p').slice(0, 35)].join('')}${'Qk1GAAAAAAAAADYAAAAoAAAA'.repeat(40)}`;
  assert.equal(at({}, JSON.stringify({ type: 'image', source: { type: 'base64', data: picture } })).status, 'pass', 'a picture written as text holds no key');
});

test('SEC-13 says when and where a key was seen', (t) => {
  const dirs = world(t, { home: {
    '.zsh_history': `: 1790000000:0;API_TOKEN=${bait.plain('one')} node x\n`,
    '.claude/history.jsonl': `${JSON.stringify({ display: `OTHER_TOKEN=${bait.plain('two')}`, timestamp: 1790000000000, project: '/work/shop' })}\n`,
  } });
  assert.deepEqual(check('SEC-13', dirs).detail, [`API_TOKEN  last seen on 2026-09-21 in ~/.zsh_history. ${unknown('another project')}`, `OTHER_TOKEN  last seen on 2026-09-21 in a session of shop in ~/.claude/history.jsonl. ${unknown('shop')}`]);
});

test('FLEET-01: a session that set up a schedule or a loop is named, and nobody is asked', (t) => {
  const dirs = world(t);
  logs(dirs, { 'a.jsonl': [mode('auto'), tool('CronCreate', { cron: '0 3 * * *' }), tool('ScheduleWakeup', { delaySeconds: 600 })], 'b.jsonl': [mode('auto'), tool('Bash', { command: 'echo CronCreate' }), tool('RemoteTrigger', { action: 'list' })] });
  assert.deepEqual(facts(mode('auto'), tool('RemoteTrigger', { action: 'run', trigger_id: 'x' })).setUpKinds, ['a run in the cloud']);
  const result = check('FLEET-01', dirs);
  assert.deepEqual([result.status, result.found, result.question], ['yours to check', ['1 of the last 2 sessions of this project set up a loop that wakes itself, a schedule: what they started cannot be seen from here'], undefined]);
  assert.match(result.step, /https:\/\/claude\.ai\/code /);
});

test('FLEET-01: the scheduled tasks of the account are read, and only one for this project is named', (t) => {
  const dirs = world(t);
  const root = realpathSync(dirs.root);
  const list = (tasks, more = false) => parseCloudTasks(`HTTP 200\n${JSON.stringify({ data: tasks, has_more: more })}`);
  const task = (extra) => ({ id: 'trig_1', name: 'Morning', enabled: true, cron_expression: 'CRON_TZ=Europe/Kyiv 42 6 * * *', derived_state: { folders: ['/somewhere/else'], permission_mode: 'auto', prompt: `do not show ${bait.plain('p')}` }, ...extra });
  const at = (cloudTasks) => check('FLEET-01', dirs, { machine: true, cloudTasks });
  const none = at(list([task(), task({ enabled: false, derived_state: { folders: [root] } })]));
  assert.deepEqual([none.status, none.note], ['pass', 'no unattended run was found; of the 1 scheduled task that your Claude account has switched on, none can work in this project']);
  for (const here of [task({ derived_state: { folders: [dirname(root)], permission_mode: 'auto' } }), task({ derived_state: { folders: [], prompt: `work in ${root}/src` } })]) {
    const result = at(list([here]));
    assert.equal(result.status, 'yours to check');
    assert.match(result.found[0], /^scheduled task "Morning", CRON_TZ=Europe\/Kyiv 42 6 \* \* \*(?:, mode auto)?  of your Claude account can work in this project$/);
    assert.ok(!JSON.stringify(result).includes('do not show'));
  }
  assert.match(at(list([task()], true)).note, /What cannot be seen from here/, 'a list that is not whole proves nothing');
  assert.equal(parseCloudTasks('HTTP 401\n{"error":"x"}'), null);
});
