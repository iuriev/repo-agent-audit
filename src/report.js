import { DIRECTIONS } from './audit.js';
import { HOW_TO_READ, LEGEND, MAX_LEVEL } from './levels.js';

/** For Claude: everything it has to say or ask, short enough to arrive whole in one answer of its shell. */
export function toBrief({ levels, results, looked, answersBroken, behind }, shown = 12) {
  const cut = (found) => (found.length > shown ? [...found.slice(0, shown), `and ${found.length - shown} more`] : found);
  const quiet = (r) => ['pass', 'not applicable'].includes(r.status);
  return JSON.stringify({
    looked,
    answersBroken,
    behind: behind || undefined,
    levels,
    legend: { howToRead: HOW_TO_READ, directions: LEGEND },
    open: results.filter((r) => !quiet(r)).map(({ id, level, title, why, next, status, found, note, detail, evidence, question, outdated, owner, reading, leftOnPurpose, items }) => ({
      id, level, title, status, why, next, found: items ? undefined : cut(found), items: items?.slice(0, 40).map((item) => ({ ...item, leftOnPurpose: item.leftOnPurpose ?? undefined })), note: note ?? undefined, detail: detail.length > 0 ? cut(detail) : undefined, evidence, question: owner || reading ? undefined : question, outdated: outdated || undefined, owner, reading, leftOnPurpose: leftOnPurpose ?? undefined,
    })),
    settled: results.filter(quiet).map(({ id, status, owner, reading }) => ({ id, status, owner, reading })),
    canTry: results.flatMap((r) => r.canTry),
    toRead: results.filter((r) => r.toRead).map(({ id, evidence, found, detail, note, question, toRead, traits }) => ({ id, evidence, start: cut([...found, ...detail]), note, question: question.ask ?? question.text, options: question.options, lookFor: toRead, traits })),
  });
}

const readBy = ({ reading }) => `Two agents read it in the code on ${reading.on} (${reading.places.join(', ')}): ${reading.text}`;

export function toText({ levels, results, looked, answersBroken, behind }, shown = 12) {
  const lines = ['What an AI agent could break here', ''];
  for (const direction of DIRECTIONS) {
    const { proven, possible, saidByOwner, readInCode } = levels[direction];
    lines.push(`  ${direction.padEnd(10)} proven ${proven}, possible ${possible}   (highest assessed: ${MAX_LEVEL})${saidByOwner > 0 ? `   ${saidByOwner} said by the owner` : ''}${readInCode > 0 ? `   ${readInCode} read in the code by agents` : ''}`);
    lines.push(`             ${LEGEND[direction].asks} Now: ${LEGEND[direction].levels[proven]}.${proven < MAX_LEVEL ? ` Level ${proven + 1}: ${LEGEND[direction].levels[proven + 1]}.` : ''}`);
  }
  lines.push('', `  ${HOW_TO_READ}`);
  const list = (items) => {
    for (const item of items.slice(0, shown)) lines.push(`      ${item}`);
    if (items.length > shown) lines.push(`      and ${items.length - shown} more, see --json`);
  };
  const by = (status) => results.filter((r) => r.status === status).sort((a, b) => a.level - b.level);

  const said = (r) => {
    if (r.reading) {
      lines.push(`    ${readBy(r)}`);
      list(r.reading.seen);
    }
    if (r.owner) lines.push(`    Said by the owner on ${r.owner.on}: ${r.owner.text}`);
  };
  if (behind > 0) lines.push('', `This folder is ${behind} commit(s) behind the remote. What they mend is still shown as it was here.`);
  if (answersBroken) lines.push('', 'Your saved answers could not be read, so none of them counts.');

  const failed = by('fail');
  lines.push('', `FAILED: ${failed.length}`);
  for (const r of failed) {
    lines.push('', `  ${r.id}  ${r.title}   (holds back level ${r.level})`);
    said(r);
    if (r.leftOnPurpose) lines.push(`    The owner knows and left it on purpose on ${r.leftOnPurpose}. The danger remains.`);
    list(r.items ? r.items.map((item) => `${item.text}${item.leftOnPurpose && !r.leftOnPurpose ? `   (left on purpose on ${item.leftOnPurpose})` : ''}`) : r.found);
    list(r.detail);
    lines.push(`    Why:  ${r.why}`, `    Next: ${r.next}`);
    if (r.note) lines.push(`    Note: ${r.note}`);
  }
  const open = by('not checked');
  lines.push('', `NOT CHECKED: ${open.length}. This does not mean fine.`);
  for (const r of open) {
    lines.push('', `  ${r.id}  ${r.title}   (level ${r.level})`, `    ${r.note ?? ''}`);
    list(r.found);
    list(r.detail);
    said(r);
    if (r.outdated) lines.push('    Your earlier answer is too old, or was about something else.');
    // Without the plugin no agent has read anything yet, so the text must not say that they failed.
    if (r.question?.text) lines.push(`    ${r.toRead && r.question.ask ? `${r.question.ask} Agents can read this for you: /repo-agent-audit:audit in Claude Code.` : r.question.text}`);
    if (r.question?.step) lines.push(`    ${r.question.text ? 'If you do not know: ' : 'To do: '}${r.question.step}`);
    if (r.canTry.length > 0) lines.push(`    --try-keys asks the providers of ${r.canTry.length} of these whether they still work`);
    if (r.question) for (const o of r.question.options) lines.push(`    --answer ${r.id}=${o.id}@${r.evidence}  ${o.text}`);
  }
  const passed = by('pass');
  lines.push('', `PASSED: ${passed.length}${passed.length > 0 ? `  ${passed.map((r) => r.id).join(', ')}` : ''}`);
  for (const r of passed) {
    if (r.reading) {
      lines.push(`  ${r.id}: ${readBy(r)}`);
      list(r.reading.seen);
    }
    if (r.owner) lines.push(`  ${r.id}: said by the owner on ${r.owner.on}: ${r.owner.text}`);
    if (!r.owner && !r.reading && r.note) lines.push(`  ${r.id}: ${r.note}`);
  }
  const none = by('not applicable');
  if (none.length > 0) lines.push(`NOT APPLICABLE: ${none.map((r) => `${r.id} (${r.reading ? readBy(r) : r.owner ? `said by the owner on ${r.owner.on}` : r.note})`).join(', ')}`);
  lines.push('', `Looked at: the project${looked.machine ? ', your own files' : ''}${looked.github ? ', GitHub access' : ''}. Nothing was changed.`);
  return `${lines.join('\n')}\n`;
}
