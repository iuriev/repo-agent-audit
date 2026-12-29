import { DIRECTIONS } from './audit.js';
import { HOW_TO_READ, LEGEND, MAX_LEVEL, levelsOf } from './levels.js';

const MARK = ['🔴', '🟡', '🟢'];

/** What holds a direction at its level: the checks of the next level that failed or are open, each with its step. */
function holding(results, levels) {
  return Object.fromEntries(DIRECTIONS.map((direction) => {
    const { proven } = levels[direction];
    const held = results.filter((r) => r.direction === direction && r.level === proven + 1 && ['fail', 'not checked'].includes(r.status));
    return [direction, held.map((r) => ({ id: r.id, status: r.status, title: r.title, todo: r.status === 'fail' ? r.next : r.question?.step ?? r.note ?? r.next }))];
  }));
}

/**
 * What mending would bring, counted and not guessed: the level of a direction once this one failure is mended
 * (`alone`), and once every failure of the direction is (`all`). What is not checked stays as it is.
 */
function mended(results) {
  const level = (direction, fixed) => levelsOf(results.filter((r) => r.direction === direction).map((r) => (fixed(r) ? { ...r, status: 'pass' } : r))).proven;
  return {
    alone: (failure) => level(failure.direction, (r) => r.id === failure.id),
    all: Object.fromEntries(DIRECTIONS.map((direction) => [direction, level(direction, (r) => r.status === 'fail')])),
  };
}

/** For Claude: everything it has to say or ask, short enough to arrive whole in one answer of its shell. */
export function toBrief(result) {
  // The shell of Claude cuts a long answer off, and a part of a report is worse than fewer examples in each line.
  let text;
  for (const [shown, lean] of [[12], [8], [5], [5, true], [3, true], [2, true]]) {
    text = JSON.stringify(lean ? withoutRepeats(brief(result, shown)) : brief(result, shown));
    if (text.length < WHOLE) break;
  }
  return text;
}

const WHOLE = 25_000;

/** What stands in two places is left in one: the step of a check in its entry, the finding that agents read in `toRead`. */
function withoutRepeats(all) {
  const read = new Set(all.toRead.map(({ id }) => id));
  return {
    ...all,
    improve: Object.fromEntries(Object.entries(all.improve).map(([direction, held]) => [direction, held.map(({ id, status }) => ({ id, status }))])),
    open: all.open.map(({ found, note, detail, ...entry }) => (read.has(entry.id) ? entry : { ...entry, found, note, detail })),
  };
}

/** Which repositories fail or are open is named; of the others it is enough how many they are. */
const inShort = (where) => where && { fail: where.fail, open: where.open, yours: where.yours.length, pass: where.pass.length, none: where.none.length };

function brief({ levels, results, looked, behind, tried, repositories }, shown) {
  const cut = (found) => (found.length > shown ? [...found.slice(0, shown), `and ${found.length - shown} more`] : found);
  const quiet = (r) => ['pass', 'not applicable'].includes(r.status);
  return {
    looked,
    behind: behind || undefined,
    repositories,
    levels,
    improve: holding(results, levels),
    afterMending: mended(results).all,
    legend: { howToRead: HOW_TO_READ, directions: LEGEND },
    yours: results.filter((r) => r.status === 'yours to check').map(({ id, direction, title, why, found, note, detail, step, repositories: where }) => ({ id, direction, title, why, repositories: inShort(where), found: cut(found), note: note ?? undefined, detail: detail.length > 0 ? cut(detail) : undefined, step })),
    open: results.filter((r) => !quiet(r) && r.status !== 'yours to check').map(({ id, direction, level, title, why, next, status, found, note, detail, evidence, question, misfit, owner, reading, toRead, apart, seen, repositories: where }) => ({
      id, direction, level, title, status, why, next, found: cut(found), note: note ?? undefined, detail: detail.length > 0 ? cut(detail) : undefined, evidence, levelIfMendedAlone: status === 'fail' ? mended(results).alone({ id, direction }) : undefined, question: owner || reading ? undefined : toRead ? unasked(question) : question, misfit: misfit || undefined, owner, reading, apart, seen, repositories: inShort(where),
    })),
    worthALook: results.filter((r) => r.look).map(({ id, look }) => ({ id, ...look })),
    settled: results.filter(quiet).map(({ id, status, owner, reading, direction, title, note, look, repositories: where }) => ({ id, status, owner, reading, repositories: inShort(where), ...(status === 'pass' ? { direction, title, note: look ? undefined : note ?? undefined } : {}) })),
    canTry: results.flatMap((r) => r.canTry),
    tried,
    toRead: results.filter((r) => r.toRead).map(({ id, evidence, found, detail, note, question, toRead, traits }) => ({ id, evidence, start: cut([...found, ...detail]), note, question: question.ask ?? question.text, options: question.options, lookFor: toRead, traits })),
  };
}

/** What agents can read in the code is not asked of the owner: a word is no proof of what the code does. Only the step stays. */
const unasked = (question) => (question?.step ? { step: question.step } : undefined);

const readBy = ({ reading }) => `Two agents read it in the code (${reading.places.join(', ')}): ${reading.text}`;

export function toText({ levels, results, looked, behind, tried, repositories }, shown = 12) {
  const lines = ['What an AI agent could break here', ''];
  for (const direction of DIRECTIONS) {
    const { proven, possible, saidByOwner, readInCode, yoursToCheck, applied } = levels[direction];
    lines.push(`  ${applied === 0 ? '⚪' : MARK[proven]} ${direction.padEnd(10)} proven ${proven}, possible ${possible}   (highest assessed: ${MAX_LEVEL})${saidByOwner > 0 ? `   ${saidByOwner} said by the owner` : ''}${readInCode > 0 ? `   ${readInCode} read in the code by agents` : ''}${yoursToCheck > 0 ? `   ${yoursToCheck} yours to check, not counted` : ''}`);
    lines.push(`                ${LEGEND[direction].asks} Now: ${LEGEND[direction].levels[proven]}.${proven < MAX_LEVEL ? ` Level ${proven + 1}: ${LEGEND[direction].levels[proven + 1]}.` : ''}`);
  }
  lines.push('', `  ${HOW_TO_READ}`);
  if (Object.values(levels).some((level) => level.applied === 0)) lines.push('  ⚪ means that no check of this direction applies here: it is neither good nor bad.');
  if (repositories) {
    lines.push('', `This folder holds ${repositories.read.length} more repositor${repositories.read.length === 1 ? 'y' : 'ies'}: ${repositories.read.join(', ')}. Each was read, and the worst one counts.`);
    if (repositories.skipped.length > 0) lines.push(`Not read, as copies or foreign programs: ${repositories.skipped.join(', ')}`);
  }
  const list = (items) => {
    for (const item of items.slice(0, shown)) lines.push(`      ${item}`);
    if (items.length > shown) lines.push(`      and ${items.length - shown} more, see --json`);
  };
  const by = (status) => results.filter((r) => r.status === status).sort((a, b) => a.level - b.level);

  const said = (r) => {
    if (r.reading) {
      lines.push(`    ${readBy(r)}`);
      if (r.status === 'fail') list(r.reading.quotes);
      list(r.reading.seen);
    }
    if (r.owner) lines.push(`    Said by the owner: ${r.owner.text}`);
  };
  if (behind > 0) lines.push('', `This folder is ${behind} commit(s) behind the remote. What they mend is still shown as it was here.`);

  const failed = by('fail');
  lines.push('', `FAILED: ${failed.length}`);
  for (const r of failed) {
    lines.push('', `  ${r.id}  ${r.title}   (holds back level ${r.level})`);
    said(r);
    list(r.found);
    list(r.detail);
    if (r.repositories) lines.push(`    Fails in ${r.repositories.fail.length}: ${r.repositories.fail.join(', ')}`);
    lines.push(`    Why:  ${r.why}`, `    Next: ${r.next}`);
    if (r.note) lines.push(`    Note: ${r.note}`);
  }
  const open = by('not checked');
  lines.push('', `NOT CHECKED: ${open.length}. This does not mean fine.`);
  if (open.some((r) => r.question)) lines.push('  An answer is given together with the scan and counts for that report alone: nothing is kept for the next run.');
  for (const r of open) {
    lines.push('', `  ${r.id}  ${r.title}   (level ${r.level})`, `    ${r.note ?? ''}`);
    list(r.found);
    list(r.detail);
    said(r);
    if (r.apart) list([...r.apart.map(({ place, quote }) => `${place}  ${quote}`), ...r.seen]);
    if (r.misfit) lines.push('    The answer given was about something else. Take the code after @ from this report.');
    // Without the plugin no agent has read anything yet, so the text must not say that they failed.
    if (r.question?.text) lines.push(`    ${r.toRead && r.question.ask ? `${r.question.ask} Agents can read this for you: /repo-agent-audit:audit in Claude Code.` : r.question.text}`);
    if (r.question?.step) lines.push(`    ${r.question.text ? 'If you do not know: ' : 'To do: '}${r.question.step}`);
    if (r.canTry.length > 0) lines.push(`    --try-keys, added to the scan, asks the providers of ${r.canTry.length} of these whether they still work`);
    if (r.question) for (const o of r.question.options) lines.push(`    --answer ${r.id}=${o.id}@${r.evidence}  ${o.text}`);
  }
  const own = by('yours to check');
  if (own.length > 0) lines.push('', `YOURS TO CHECK: ${own.length}. No program on this machine can see these, so nobody is asked and they are no part of a level.`);
  for (const r of own) {
    lines.push('', `  ${r.id}  ${r.title}`, `    ${r.note ?? ''}`);
    list(r.found);
    list(r.detail);
    lines.push(`    Why:  ${r.why}`);
    if (r.step) lines.push(`    How:  ${r.step}`);
  }
  const passed = by('pass');
  lines.push('', `PASSED: ${passed.length}${passed.length > 0 ? `  ${passed.map((r) => r.id).join(', ')}` : ''}`);
  for (const r of passed) {
    if (r.reading) {
      lines.push(`  ${r.id}: ${readBy(r)}`);
      list(r.reading.seen);
    }
    if (r.owner) lines.push(`  ${r.id}: said by the owner: ${r.owner.text}`);
    if (!r.owner && !r.reading && r.note) lines.push(`  ${r.id}: ${r.note}`);
    if (r.look) list([...r.look.seen, `To do: ${r.look.step}`]);
  }
  const none = by('not applicable');
  if (none.length > 0) lines.push(`NOT APPLICABLE: ${none.map((r) => `${r.id} (${r.reading ? readBy(r) : r.owner ? 'said by the owner' : r.note})`).join(', ')}`);
  const improve = holding(results, levels);
  lines.push('', 'TO RAISE EACH LEVEL');
  for (const direction of DIRECTIONS) {
    const { proven } = levels[direction];
    lines.push('', `  ${MARK[proven]} ${direction}: ${proven} of ${MAX_LEVEL}${proven === MAX_LEVEL ? '. Nothing to do: this is the highest level that is assessed.' : `, to reach ${proven + 1}:`}`);
    for (const held of improve[direction]) lines.push(`      ${held.id}  ${held.status === 'fail' ? 'mend' : 'settle'}: ${held.todo}`);
  }
  if (tried) lines.push('', `Keys tried: ${tried.length}. To scan again without asking their services once more: ${tried.map((text) => `--tried ${text}`).join(' ')}`);
  lines.push('', `Looked at: the project${looked.machine ? ', your own files' : ''}${looked.github ? ', GitHub access' : ''}. Nothing was changed.`);
  return `${lines.join('\n')}\n`;
}
