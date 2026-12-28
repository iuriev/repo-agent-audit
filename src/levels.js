export const MAX_LEVEL = 2;

/** `proven`: every check up to there is settled. `possible`: nothing up to there failed. */
export function levelsOf(results) {
  const upTo = (allowed) => {
    let level = 0;
    while (level < MAX_LEVEL && results.filter((r) => r.level <= level + 1).every((r) => allowed.includes(r.status))) level += 1;
    return level;
  };
  return { proven: upTo(['pass', 'not applicable', 'yours to check']), possible: upTo(['pass', 'not applicable', 'yours to check', 'not checked']) };
}

/** What each direction asks and what each level means, in words for somebody who never saw this tool. */
export const LEGEND = {
  security: { asks: 'What can an agent reach: keys, servers, production?', levels: ['an agent can reach live keys or production', 'no live keys within reach, dangerous actions are refused', 'access is narrow and expires, text from strangers is kept apart'] },
  isolation: { asks: 'Do two agents that work at once disturb each other?', levels: ['sessions disturb each other', 'each session has its own working tree', 'each also has its own database, ports and caches'] },
  pipeline: { asks: 'Can a mistake get past the checks and reach the users?', levels: ['the checks can be skipped', 'the deploy waits for checks that it runs itself', 'the agent cannot change the checks that judge it'] },
  delivery: { asks: 'How does a new version get out, and can it be taken back?', levels: ['by hand', 'one repeatable deploy from CI', 'the rollback and the restore of a backup were tried'] },
  fleet: { asks: 'What happens when an agent works and nobody watches?', levels: ['an agent is safe only while somebody watches', 'runs without a person are limited and guarded', 'the same guards hold wherever the agent runs'] },
};
export const HOW_TO_READ = 'Levels go from 0 to 2, higher is safer. "Proven" is the level that the evidence shows. "Possible" is the level that could be reached once everything not checked is settled. One failure is enough to hold a direction down: there is no average. What no program on this machine can see is listed apart as yours to check, and is no part of a level.';
