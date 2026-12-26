import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { readOwn } from './collect/files.js';
import { git } from './collect/git.js';
import { QUESTIONS } from './questions.js';

export const VALID_DAYS = 90;
const DAY = 86_400_000;

/** All working trees of one repository share the answers. */
function identity(root) {
  const real = realpathSync(root);
  try {
    const common = git(real, ['rev-parse', '--git-common-dir']).trim();
    return `${realpathSync(isAbsolute(common) ? common : join(real, common))}\0${git(real, ['rev-parse', '--show-prefix']).trim()}`;
  } catch {
    return real;
  }
}

export const answersFile = (root, home) => join(home, '.config/repo-agent-audit', `${createHash('sha256').update(identity(root)).digest('hex').slice(0, 16)}.json`);

/**
 * What an answer is about. When the check finds something else, the old answer no longer covers it.
 * Made only of the text that is printed anyway; a line that moved is not news.
 */
export const evidenceOf = (id, found, note, basis) => createHash('sha256').update(JSON.stringify([id, [...found].map((text) => text.replace(/:\d+(?= {2}|$)/g, '')).sort(), note, ...(basis ? [basis] : [])])).digest('hex').slice(0, 8);

/** One line of a finding, so that the owner can leave that one on purpose and no other. A line that moved is the same line. */
export const itemCode = (id, text) => createHash('sha256').update(JSON.stringify([id, 'one', text.replace(/:\d+(?= {2}|$)/g, '')])).digest('hex').slice(0, 8);

/** The day on which the owner left this on purpose, or null. One check can hold several notes: the whole of it, or single lines. */
export function leftOn(records, code, now) {
  const list = Array.isArray(records) ? records : records ? [records] : [];
  return list.find((record) => standing(record, code, now) === 'fresh')?.on ?? null;
}

const EMPTY = () => ({ schemaVersion: 1, answers: {}, accepted: {} });

export function readAnswers(root, home) {
  const text = readOwn(answersFile(root, home));
  if (text === null) return EMPTY();
  const saved = JSON.parse(text);
  const isMap = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (saved?.schemaVersion !== 1 || !isMap(saved.answers) || !isMap(saved.accepted) || !isMap(saved.readings ?? {})) throw new Error('unknown format');
  return saved;
}

/** 'fresh', or why the record does not count. */
export function standing(record, evidence, now) {
  if (!record || record.evidence !== evidence) return 'other';
  const age = now - Date.parse(record.on);
  return age >= -DAY && age < VALID_DAYS * DAY ? 'fresh' : 'old';
}

const READING = /^([A-Z]+-\d{2})=([a-z-]+)@([0-9a-f]{8}):(.{1,300}):(\d{1,7})$/;

const TRAIT = /^([A-Z]+-\d{2})=([a-z-]+):(.{1,300}):(\d{1,7})$/;

/**
 * What the reading agents found, one text for each agent. Null unless every question has two agents or more that
 * agree, and every place can be cited: what only one of them saw stays "not checked".
 */
export function parseReadings(texts, reader, traits = []) {
  const readings = new Map();
  for (const text of texts) {
    const [, id, option, evidence, file, line] = READING.exec(text) ?? [];
    const place = id && Object.hasOwn(QUESTIONS, id) && QUESTIONS[id].read && QUESTIONS[id].options.some((o) => o.id === option) ? reader.cite(file, Number(line)) : null;
    if (!place) return null;
    const reading = readings.get(id) ?? { id, option, evidence, agents: 0, places: [] };
    if (reading.option !== option || reading.evidence !== evidence) return null;
    reading.agents += 1;
    if (!reading.places.some((p) => p.file === file && p.line === place.line)) reading.places.push(place);
    readings.set(id, reading);
  }
  for (const text of traits) {
    const [, id, what, file, line] = TRAIT.exec(text) ?? [];
    const place = readings.has(id) && Object.hasOwn(QUESTIONS[id].traits ?? {}, what) ? reader.cite(file, Number(line)) : null;
    if (!place) return null;
    const reading = readings.get(id);
    reading.traits = [...(reading.traits ?? []).filter((t) => t.what !== what || t.file !== file || t.line !== place.line), { what, ...place }];
  }
  return [...readings.values()].every((r) => r.agents > 1) ? [...readings.values()] : null;
}

const RECORD = /^([A-Z]+-\d{2})(?:=([a-z-]+))?@([0-9a-f]{8})$/;

/** Returns the new record, or null when the text is not one of the known answers. */
export function parseRecord(text, kind) {
  const [, id, option, evidence] = RECORD.exec(text) ?? [];
  if (!id || (kind === 'accepted') !== (option === undefined)) return null;
  if (kind === 'answers' && !(Object.hasOwn(QUESTIONS, id) && QUESTIONS[id].options.some((o) => o.id === option))) return null;
  return { id, option, evidence };
}

export function saveAnswers(root, home, { answers = [], accepted = [], readings = [], tried = null, forget = [] }, now = Date.now()) {
  const saved = readAnswers(root, home);
  const on = new Date(now).toISOString().slice(0, 10);
  for (const id of forget) {
    delete saved.answers[id];
    delete saved.accepted[id];
    delete saved.readings?.[id];
  }
  for (const { id, option, evidence } of answers) saved.answers[id] = { option, evidence, on };
  for (const { id, evidence } of accepted) {
    const kept = [saved.accepted[id] ?? []].flat().filter((record) => record?.evidence !== evidence);
    saved.accepted[id] = kept.length > 0 ? [...kept, { evidence, on }] : { evidence, on };
  }
  for (const { id, option, evidence, places, traits } of readings) saved.readings = { ...saved.readings, [id]: { option, evidence, places, traits, on } };
  if (tried) saved.tried = tried;
  const file = answersFile(root, home);
  const folder = join(file, '..');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const draft = `${file}.${randomUUID()}`;
  try {
    writeFileSync(draft, `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    chmodSync(draft, 0o600);
    renameSync(draft, file);
  } finally {
    rmSync(draft, { force: true });
  }
  return file;
}
