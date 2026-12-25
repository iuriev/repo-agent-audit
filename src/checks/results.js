export const pass = (note) => ({ status: 'pass', found: [], note });
export const fail = (found, note) => ({ status: 'fail', found, note });
export const unknown = (note, found = []) => ({ status: 'not checked', found, note });
/** Not checked, and the owner can settle it (src/questions.js). `unknown` is for what the owner cannot settle by an answer. */
export const question = (note, found = []) => ({ status: 'not checked', found, note, askable: true });
export const none = (note) => ({ status: 'not applicable', found: [], note });
/** Counts and dates: shown, but not a part of what an answer is about, because they change by themselves. */
export const withDetail = (result, detail) => ({ ...result, detail });
export const at = ({ file, line }) => (line ? `${file}:${line}` : file);
