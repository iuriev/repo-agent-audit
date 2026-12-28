export const pass = (note) => ({ status: 'pass', found: [], note });
export const fail = (found, note) => ({ status: 'fail', found, note });
export const unknown = (note, found = []) => ({ status: 'not checked', found, note });
/** Not checked, and the owner can settle it (src/questions.js). `unknown` is for what the owner cannot settle by an answer. */
export const question = (note, found = []) => ({ status: 'not checked', found, note, askable: true });
/** What no program on this machine can see. It is listed apart with its step, nobody is asked, and it is no part of a level: a word is not proof, and a guess is not a failure. */
export const yours = (note, found = [], step = null) => ({ status: 'yours to check', found, note, step });
export const none = (note) => ({ status: 'not applicable', found: [], note });
/** Counts and dates: shown, but not a part of what an answer is about, because they change by themselves. */
export const withDetail = (result, detail) => ({ ...result, detail });
export const at = ({ file, line }) => (line ? `${file}:${line}` : file);
