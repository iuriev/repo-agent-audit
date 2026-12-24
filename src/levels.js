export const MAX_LEVEL = 2;

/** `proven`: every check up to there is settled. `possible`: nothing up to there failed. */
export function levelsOf(results) {
  const upTo = (allowed) => {
    let level = 0;
    while (level < MAX_LEVEL && results.filter((r) => r.level <= level + 1).every((r) => allowed.includes(r.status))) level += 1;
    return level;
  };
  return { proven: upTo(['pass', 'not applicable']), possible: upTo(['pass', 'not applicable', 'not checked']) };
}
