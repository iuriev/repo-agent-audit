// Nothing is kept between two scans. What the owner answers and what agents read is given to the scan that prints the
// report, and is gone with it: every run is a new assessment (owner's decision, 2026-12-28).
import { createHash } from 'node:crypto';
import { QUESTIONS } from './questions.js';

/**
 * What an answer is about. When the check finds something else, the answer does not fit it.
 * Made only of the text that is printed anyway; a line that moved is not news.
 */
export const evidenceOf = (id, found, note, basis) => createHash('sha256').update(JSON.stringify([id, [...found].map((text) => text.replace(/:\d+(?= {2}|$)/g, '')).sort(), note, ...(basis ? [basis] : [])])).digest('hex').slice(0, 8);

const READING = /^([A-Z]+-\d{2})=([a-z-]+)@([0-9a-f]{8}):(.{1,300}):(\d{1,7})$/;

const TRAIT = /^([A-Z]+-\d{2})=([a-z-]+):(.{1,300}):(\d{1,7})$/;

/** Two agents that name lines this close speak of the same thing. */
const NEAR = 10;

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
    const reading = readings.get(id) ?? { id, option, evidence, agents: 0, together: false, places: [] };
    if (reading.option !== option || reading.evidence !== evidence) return null;
    reading.agents += 1;
    reading.together ||= reading.places.some((p) => p.file === file && Math.abs(p.line - place.line) <= NEAR);
    if (!reading.places.some((p) => p.file === file && p.line === place.line)) reading.places.push(place);
    readings.set(id, reading);
  }
  for (const text of traits) {
    const [, id, what, file, line] = TRAIT.exec(text) ?? [];
    const place = readings.has(id) && Object.hasOwn(QUESTIONS[id].traits ?? {}, what) ? reader.cite(file, Number(line)) : null;
    if (!place) return null;
    // A text of instructions runs nothing: what it says of the network or of files is no trait of a program.
    // A command that installs something is one that the agent will run, so that one stays.
    if (what !== 'installs' && /\.(?:md|mdx|txt|rst)$/i.test(file)) continue;
    const reading = readings.get(id);
    reading.traits = [...(reading.traits ?? []).filter((t) => t.what !== what || t.file !== file || t.line !== place.line), { what, ...place }];
  }
  return [...readings.values()].every((r) => r.agents > 1) ? [...readings.values()] : null;
}

const RECORD = /^([A-Z]+-\d{2})=([a-z-]+)@([0-9a-f]{8})$/;

/** Returns the answer, or null when the text is not one of the known answers. */
export function parseRecord(text) {
  const [, id, option, evidence] = RECORD.exec(text) ?? [];
  if (!id || !(Object.hasOwn(QUESTIONS, id) && QUESTIONS[id].options.some((o) => o.id === option))) return null;
  return { id, option, evidence };
}

/** Names a key that was tried without quoting anything of it: the kind, the file and the folder it was seen in. */
export const triedCode = ({ file, name, folder }) => createHash('sha256').update(JSON.stringify(['tried', file, name, folder ?? null])).digest('hex').slice(0, 8);

const TRIED = /^([0-9a-f]{8})=(works|dead|unknown)$/;

/** What an earlier scan of the same run found out about old keys, given back to it. Null when a text is not one of them. */
export function parseTried(texts) {
  const states = new Map();
  for (const text of texts) {
    const [, code, state] = TRIED.exec(text) ?? [];
    if (!code) return null;
    states.set(code, state);
  }
  return states;
}
