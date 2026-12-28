import { safeLabel } from './secrets.js';

/**
 * The scheduled tasks of the owner's Claude account, as its own list gives them (the tool RemoteTrigger, action
 * "list", of Claude Code). The scanner cannot ask for that list: only a session of Claude Code can, so the skill
 * hands over what it got, untouched. Text before the first brace, such as a status line, is dropped.
 * Null when this is not such a list.
 */
export function parseCloudTasks(text) {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let list;
  try {
    list = JSON.parse(text.slice(start));
  } catch {
    return null;
  }
  return Array.isArray(list?.data) && list.data.every((task) => task && typeof task === 'object') ? { tasks: list.data, complete: list.has_more !== true } : null;
}

const inside = (folder, other) => folder === other || other.startsWith(`${folder.replace(/\/$/, '')}/`);

/**
 * Which of the tasks that are switched on can work in this project: one that is given its folder, a folder around
 * it or one within it, or that names the folder or the repository anywhere, in its prompt too.
 * Of a task only its name, its schedule and its mode are ever shown, never its prompt.
 */
export function cloudTasksHere({ tasks, complete }, root, repository) {
  const on = tasks.filter((task) => task.enabled === true);
  const names = [root, repository && `github.com/${repository}`].filter(Boolean);
  const here = on.filter((task) => {
    const folders = (task.derived_state?.folders ?? []).filter((folder) => typeof folder === 'string' && folder.startsWith('/'));
    return folders.some((folder) => inside(folder, root) || inside(root, folder)) || names.some((name) => JSON.stringify(task).includes(name));
  });
  return {
    complete,
    on: on.length,
    here: here.map((task) => ({
      name: safeLabel(String(task.name ?? '').slice(0, 60)) || 'a task without a name',
      schedule: /^[\w=/ ,*-]{1,80}$/.test(task.cron_expression ?? '') ? task.cron_expression : null,
      mode: /^\w{1,30}$/.test(task.derived_state?.permission_mode ?? '') ? task.derived_state.permission_mode : null,
    })),
  };
}
