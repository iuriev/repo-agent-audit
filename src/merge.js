// One verdict out of many: a project whose folder holds several repositories is as good as its worst one.
import { lstatSync } from 'node:fs';
import { join } from 'node:path';

/** What each repository answers for itself. The other checks look at the whole folder or at the machine. */
export const OF_REPOSITORY = new Set(['SEC-02', 'SEC-04', 'SEC-07', 'ISO-01', 'ISO-02', 'ISO-03', 'ISO-04', 'ISO-05', 'PIPE-01', 'PIPE-02', 'PIPE-03', 'PIPE-04', 'PIPE-05', 'DEL-01', 'DEL-02', 'DEL-03', 'FLEET-01']);
const WORST_FIRST = ['fail', 'not checked', 'yours to check', 'pass', 'not applicable'];
const HERE = 'the outer folder';

const isFile = (path) => {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
};
const few = (names) => `${names.slice(0, 4).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''}`;

/** Lines of several repositories, each with its place. What many say word for word is said once, and each comes early. */
function lines(root, parts, pick) {
  const byText = new Map();
  const rows = parts.map(({ name, result }) => pick(result).map((text) => {
    const file = text.split('  ')[0].replace(/:\d+$/, '');
    if (name === '' || isFile(join(root, name, file))) return { text: name === '' ? text : `${name}/${text}`, key: null };
    byText.set(text, [...(byText.get(text) ?? []), name]);
    return { text, key: text };
  }));
  const out = [];
  for (let i = 0; i < Math.max(0, ...rows.map((row) => row.length)); i += 1) for (const row of rows) if (row[i]) out.push(row[i].key === null ? row[i].text : `${few(byText.get(row[i].key))}: ${row[i].text}`);
  return [...new Set(out)];
}

/** `parts` are { name, result }, the outer folder first with the name ''. */
export function merged(root, id, parts) {
  const [outer, ...inner] = parts;
  // An outer folder without an address on GitHub, or with nothing to deploy, has nothing of its own to answer for.
  const empty = (['SEC-04', 'SEC-07'].includes(id) && !outer.repository) || (id === 'DEL-01' && outer.result.status === 'not checked' && outer.result.found.length === 0);
  // The tasks of the account and the logs are looked at once, for the outer folder.
  const counted = [...(empty ? [] : [outer]), ...(id === 'FLEET-01' ? inner.filter(({ result }) => ['fail', 'not checked'].includes(result.status)) : inner)];
  const status = WORST_FIRST.find((one) => counted.some(({ result }) => result.status === one));
  const worst = counted.filter(({ result }) => result.status === status);
  const names = (...wanted) => counted.filter(({ result }) => wanted.includes(result.status)).map(({ name }) => name || HERE);
  const notes = Map.groupBy(worst.filter(({ result }) => result.note), ({ result }) => result.note);
  const open = names('not checked');
  const steps = [...new Set(worst.map(({ result }) => result.step).filter(Boolean))];
  return {
    status,
    found: lines(root, worst, (result) => result.found),
    note: notes.size === 0 ? undefined : notes.size === 1 ? [...notes.keys()][0] : `${[...notes].slice(0, 2).map(([note, who]) => `${few(who.map(({ name }) => name || HERE))}: ${note}`).join(' ')}${notes.size > 2 ? ` And ${notes.size - 2} more of this kind.` : ''}`,
    detail: [...lines(root, worst, (result) => result.detail ?? []), ...(status === 'fail' && open.length > 0 ? [`not checked in ${open.join(', ')}`] : [])],
    step: steps.length === 0 ? undefined : steps.length === 1 ? steps[0] : `${steps[0]} The same for each of the other repositories, with its own name.`,
    nextToo: worst.find(({ result }) => result.nextToo)?.result.nextToo,
    // An answer or a reading settles only what can be settled so, and then all of it.
    askable: worst.every(({ result }) => result.askable),
    repositories: { fail: names('fail'), open, yours: names('yours to check'), pass: names('pass'), none: names('not applicable') },
  };
}
