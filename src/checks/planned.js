const PLANNED = {
  isolation: [
    ['ISO-01', 1, 'Scripts stop only their own processes'],
    ['ISO-02', 2, 'Ports are configurable and never change silently'],
    ['ISO-03', 2, 'A second working tree gets its own database'],
    ['ISO-04', 2, 'Working trees share no env files, packages or container names'],
    ['ISO-05', 2, 'Background jobs run only when switched on'],
  ],
  pipeline: [
    ['PIPE-01', 1, 'The deploy waits for its own checks'],
    ['PIPE-02', 1, 'One command installs the project with exact versions'],
    ['PIPE-03', 2, 'The branch that deploys is protected'],
    ['PIPE-04', 2, 'Workflows give no secrets to foreign code'],
    ['PIPE-05', 2, 'The agent cannot change the checks that judge it'],
  ],
  delivery: [
    ['DEL-01', 1, 'The deploy runs in CI'],
    ['DEL-02', 2, 'A rollback is one command and was tried'],
    ['DEL-03', 2, 'A backup was restored, and the agent cannot delete it'],
  ],
  fleet: [
    ['FLEET-01', 1, 'Unattended runs are limited'],
    ['FLEET-02', 1, 'The repository holds instructions for the agent'],
    ['FLEET-03', 2, 'The guards also reach a cloud agent'],
  ],
};

export const planned = Object.entries(PLANNED).flatMap(([direction, checks]) =>
  checks.map(([id, level, title]) => ({ id, level, title, direction, planned: true, run: () => ({ status: 'not checked', found: [], note: 'This version does not check it yet.' }) })),
);
