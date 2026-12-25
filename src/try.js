// Asks a provider whether a key from a history still works. Only when the owner says so (--try-keys): the key leaves
// the machine, to its own provider and nowhere else. Kept is only "works", "dead" or "unknown", never the key.
import { statSync } from 'node:fs';
import { readBigFile } from './collect/files.js';
import { historyFiles, originOf } from './collect/machine.js';
import { valuesToTry } from './collect/secrets.js';

// How each answers to a wrong key was seen on 2026-12-25; what 403 means is in the documentation of PostHog.
const bearer = (value) => ({ headers: { Authorization: `Bearer ${value}` } });
const ASK = {
  'a Telegram bot token': (value) => [[`https://api.telegram.org/bot${value}/getMe`, {}]],
  'a personal PostHog key': (value) => ['us', 'eu'].map((place) => [`https://${place}.posthog.com/api/users/@me/`, bearer(value)]),
};
export const TRYABLE = Object.keys(ASK);

async function stateOf(name, value, fetcher) {
  const answers = await Promise.all(
    ASK[name](value).map(async ([url, options]) => {
      try {
        const { status } = await fetcher(url, { ...options, method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000) });
        return status === 200 || status === 403 ? 'works' : status === 401 ? 'dead' : 'unknown';
      } catch {
        // The error would quote the address, and with Telegram the address holds the key.
        return 'unknown';
      }
    }),
  );
  return ['works', 'unknown', 'dead'].find((state) => answers.includes(state));
}

/** One entry for each kind, file and folder. It is dead only when all keys of that entry are. */
export async function tryKeys(root, home, fetcher = fetch) {
  const entries = new Map();
  const values = new Map();
  for (const [file, path] of historyFiles(home, root)) {
    try {
      if (!statSync(path).isFile()) continue;
      readBigFile(path, (text) => {
        if (valuesToTry(text, TRYABLE).length === 0) return;
        for (const line of text.split('\n')) {
          for (const { name, value } of valuesToTry(line, TRYABLE)) {
            const { day, folder } = originOf(line);
            const id = JSON.stringify([file, name, folder]);
            const entry = entries.get(id) ?? { file, name, folder, day: '', values: new Set() };
            if (day > entry.day) entry.day = day;
            entry.values.add(value);
            entries.set(id, entry);
            values.set(value, name);
          }
        }
      });
    } catch {
      // The scan reports files that cannot be read.
    }
  }
  const states = new Map();
  for (const [value, name] of values) states.set(value, await stateOf(name, value, fetcher));
  return [...entries.values()].map(({ values: own, ...entry }) => ({ ...entry, state: ['works', 'unknown', 'dead'].find((state) => [...own].some((value) => states.get(value) === state)) }));
}
