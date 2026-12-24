export const pass = (note) => ({ status: 'pass', found: [], note });
export const fail = (found, note) => ({ status: 'fail', found, note });
export const unknown = (note, found = []) => ({ status: 'not checked', found, note });
export const none = (note) => ({ status: 'not applicable', found: [], note });
export const at = ({ file, line }) => (line ? `${file}:${line}` : file);
