import { DIRECTIONS } from './audit.js';
import { MAX_LEVEL } from './levels.js';

export function toText({ levels, results, looked }, shown = 12) {
  const lines = ['What an AI agent could break here', ''];
  for (const direction of DIRECTIONS) {
    const { proven, possible } = levels[direction];
    const assessed = results.some((r) => r.direction === direction && !r.planned);
    lines.push(`  ${direction.padEnd(10)} ${assessed ? `proven ${proven}, possible ${possible}   (highest assessed: ${MAX_LEVEL})` : 'not checked in this version'}`);
  }
  const list = (items) => {
    for (const item of items.slice(0, shown)) lines.push(`      ${item}`);
    if (items.length > shown) lines.push(`      and ${items.length - shown} more, see --json`);
  };
  const by = (status) => results.filter((r) => r.status === status && !r.planned).sort((a, b) => a.level - b.level);

  const failed = by('fail');
  lines.push('', `FAILED: ${failed.length}`);
  for (const r of failed) {
    lines.push('', `  ${r.id}  ${r.title}   (holds back level ${r.level})`);
    list(r.found);
    lines.push(`    Why:  ${r.why}`, `    Next: ${r.next}`);
    if (r.note) lines.push(`    Note: ${r.note}`);
  }
  const open = by('not checked');
  lines.push('', `NOT CHECKED: ${open.length}. This does not mean fine.`);
  for (const r of open) {
    lines.push('', `  ${r.id}  ${r.title}   (level ${r.level})`, `    ${r.note ?? ''}`);
    list(r.found);
  }
  const passed = by('pass');
  lines.push('', `PASSED: ${passed.length}${passed.length > 0 ? `  ${passed.map((r) => r.id).join(', ')}` : ''}`);
  for (const r of passed) if (r.note) lines.push(`  ${r.id}: ${r.note}`);
  const none = by('not applicable');
  if (none.length > 0) lines.push(`NOT APPLICABLE: ${none.map((r) => `${r.id} (${r.note})`).join(', ')}`);
  lines.push('', `Looked at: the project${looked.machine ? ', your own files' : ''}${looked.github ? ', GitHub access' : ''}. Nothing was changed.`);
  return `${lines.join('\n')}\n`;
}
