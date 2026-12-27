import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { strangersStopped } from '../src/collect/isolation.js';
import { bait, check, commitAll, git, world } from './helpers.js';

const cases = (id, table) => {
  for (const [name, project, expected] of table) test(`${id}: ${name}`, (t) => assert.equal(check(id, world(t, { project })).status, expected));
};
const dev = (command, more = {}) => ({ 'package.json': { scripts: { dev: command } }, ...more });

test('ISO-01: a stranger is told from an own process', () => {
  for (const line of ['pkill node', 'sudo killall -9 node', 'lsof -ti:3000 | xargs kill -9', 'kill $(lsof -t -i:3000)', 'fuser -k 3000/tcp', 'npx kill-port 3000', 'docker stop $(docker ps -q)', 'cd "$ROOT" && pkill node', 'docker exec app true && pkill node', 'docker exec app ls; killall node', 'docker exec app sh -c "kill $(lsof -t -i:3000)"']) assert.ok(strangersStopped(line), line);
  for (const line of ['kill "$PID"', 'kill %1', 'pkill -P $$', 'pkill -f "$PWD/server.js"', '# pkill node', 'docker compose down', 'lsof -i :3000', 'npm run skill']) assert.equal(strangersStopped(line), null, line);
});
test('ISO-01: a name looked up inside a container stays in that container', () => {
  for (const line of ['docker exec app pkill -f marker', 'docker compose exec web killall node', 'podman exec app pkill node', 'kubectl exec pod -- pkill node', "spawnSync('docker', ['exec', names.container, 'pkill', '-f', MARKER]);"]) assert.equal(strangersStopped(line), null, line);
});
cases('ISO-01', [
  ['in a package script', { 'package.json': { scripts: { stop: 'kill-port 3000' } } }, 'fail'],
  ['started from code', { 'a.mjs': "execSync('pkill node');\n" }, 'fail'],
  ['started from code inside a container', { 'a.mjs': "spawnSync('docker', ['exec', name, 'pkill', '-f', MARKER]);\n" }, 'pass'],
  ['a guard that names the command', { 'guard.py': 'BLOCKED = ["pkill", "killall"]\n' }, 'pass'],
  ['a document that names the command', { 'README.md': 'Never run pkill node\n' }, 'pass'],
]);

cases('ISO-02', [
  ['Next.js without a port moves', dev('next dev'), 'fail'],
  ['Next.js with a fixed port', dev('next dev -p 3100'), 'fail'],
  ['Next.js with a variable', dev('next dev -p ${PORT:-3100}'), 'pass'],
  ['Vite without a config moves', dev('vite'), 'fail'],
  ['Vite, strict, with a fixed port', dev('vite', { 'vite.config.ts': 'export default { server: { port: 5173, strictPort: true } }' }), 'fail'],
  ['Vite, strict, with a variable', dev('vite --host', { 'vite.config.ts': 'export default { server: { port: ports.web, strictPort: true } }' }), 'pass'],
  ['a server of its own with a variable', dev('tsx watch --env-file=.env src/index.ts', { 'src/index.ts': 'app.listen(Number(process.env.PORT ?? 3001));' }), 'pass'],
  ['a server of its own with a fixed port', dev('node server.js', { 'server.js': 'app.listen(3001);' }), 'fail'],
  ['a script that only starts others', dev('concurrently "npm run dev -w web" "npm run dev -w api"'), 'not applicable'],
  ['a tool it does not know', dev('astro dev'), 'not checked'],
  ['vitest is not Vite', { 'package.json': { scripts: { 'dev:test': 'vitest' } } }, 'not checked'],
]);

const database = { 'docker-compose.yml': 'services:\n  db:\n    image: postgres:17\n' };
cases('ISO-03', [
  ['no database', { 'a.js': '' }, 'not applicable'],
  ['a database in a file is separate by itself', { '.env': 'DATABASE_URL=file:./dev.db\n' }, 'not applicable'],
  ['a database and nothing else', database, 'not checked'],
  ['a script that prepares a tree is not a proof', { ...database, 'up.mjs': '// git worktree\nCREATE DATABASE x' }, 'not checked'],
]);

function twoTrees(t, first, second) {
  const secret = bait.plain('the database');
  const url = (name) => `DATABASE_URL=postgres://u:${secret}@localhost:5432/${name}\n`;
  const dirs = world(t, { project: { ...database, '.gitignore': '.env\nnode_modules\n' } });
  commitAll(dirs.root);
  git(dirs.root, 'worktree', 'add', '-q', join(dirs.home, 'second'));
  writeFileSync(join(dirs.root, '.env'), url(first));
  writeFileSync(join(dirs.home, 'second/.env'), url(second));
  return { dirs, secret };
}
test('ISO-03: two real trees with one database fail, and its address stays inside', (t) => {
  const { dirs, secret } = twoTrees(t, 'app', 'app');
  const found = check('ISO-03', dirs);
  assert.equal(found.status, 'fail');
  assert.ok(!JSON.stringify(found).includes(secret.slice(0, 8)));
  assert.equal(check('ISO-03', dirs, {}).status, 'not checked', 'other folders are read only with --machine');
});
test('ISO-03: two real trees with two databases pass', (t) => assert.equal(check('ISO-03', twoTrees(t, 'app', 'app_second').dirs).status, 'pass'));

cases('ISO-04', [
  ['a fixed container name', { 'docker-compose.yml': 'services:\n  db:\n    container_name: app-db\n' }, 'fail'],
  ['a container name with a variable', { 'docker-compose.yml': 'services:\n  db:\n    container_name: ${TREE}-db\n' }, 'pass'],
  ['a folder that only starts like production', { 'products/docker-compose.yml': 'services:\n  db:\n    container_name: app-db\n' }, 'fail'],
  ['a production file by name', { 'docker-compose.prod.yml': 'name: app\n' }, 'pass'],
  ['a fixed name in production only', { 'deploy/docker-compose.yml': 'name: app\n' }, 'pass'],
  ['packages linked by a script', { 'up.sh': 'ln -s ../main/node_modules node_modules\n' }, 'fail'],
  ['packages linked by Claude Code', { '.claude/settings.json': { worktree: { symlinkDirectories: ['node_modules'] } } }, 'fail'],
  ['env files copied into every tree', { '.worktreeinclude': '.env\n' }, 'fail'],
  ['another link', { 'up.sh': 'ln -s a b\n' }, 'pass'],
]);
test('ISO-04: a real link between trees', (t) => {
  const { dirs } = twoTrees(t, 'a', 'b');
  mkdirSync(join(dirs.root, 'node_modules'));
  symlinkSync(join(dirs.root, 'node_modules'), join(dirs.home, 'second/node_modules'));
  assert.deepEqual(check('ISO-04', dirs).found, ['tree second  node_modules is a link']);
});

const cron = "import cron from 'node-cron';\n";
cases('ISO-05', [
  ['no jobs', { 'a.js': 'setTimeout(f, 1)' }, 'not applicable'],
  ['on until switched off', { 'jobs.js': `${cron}if (process.env.JOBS !== 'false') startJobs();\n` }, 'fail'],
  ['on by default, and an unrelated script prepares trees', { 'jobs.js': `${cron}if (process.env.JOBS !== 'false') startJobs();\n`, 'up.mjs': '// git worktree\nwrite(".env")' }, 'fail'],
  ['on by default, and that script names the switch', { 'jobs.js': `${cron}if (process.env.JOBS !== 'false') startJobs();\n`, 'up.mjs': '// git worktree\nwrite(".env", "JOBS=false")' }, 'not checked'],
  ['off until switched on', { 'jobs.js': `${cron}if (process.env.JOBS === 'true') startJobs();\n` }, 'not checked'],
  ['no switch at all', { 'jobs.js': cron }, 'not checked'],
  ['another setting that is on by default', { 'jobs.js': cron, 'a.js': "if (process.env.CACHE !== 'false') warm();\n" }, 'not checked'],
]);

test('generated copies of the project are not looked at', (t) => {
  const dirs = world(t, { project: { '.gitignore': 'sandbox/\n', 'sandbox/package.json': { scripts: { dev: 'next dev', stop: 'pkill node' } } } });
  commitAll(dirs.root);
  git(dirs.root, 'rm', '-q', '-r', '--cached', 'sandbox');
  git(dirs.root, 'commit', '-q', '-m', 'out');
  assert.equal(check('ISO-01', dirs).status, 'pass');
  assert.equal(check('ISO-02', dirs).status, 'not applicable');
});

test('a working tree that does not belong to the repository is not read', (t) => {
  const { dirs } = twoTrees(t, 'app', 'app');
  writeFileSync(join(dirs.home, 'second/.git'), 'gitdir: /somewhere/else\n');
  appendFileSync(join(dirs.root, '.env'), '');
  assert.equal(check('ISO-03', dirs).status, 'not checked');
});
