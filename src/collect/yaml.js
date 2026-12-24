/** The line of each key of a parsed map: `map[LINES].jobs`. */
export const LINES = Symbol('lines');

const KEY = /^(?:"([^"]*)"|'([^']*)'|([^\s"'[\]{}&*!|>%@`#,-][^#]*?|-[^\s#][^#]*?))\s*:(?:\s+(.*)|)$/;
const unreadable = (line) => Object.assign(new Error(`yaml line ${line}`), { code: 'YAML' });

function withoutComment(text) {
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === '\\' && quote === '"') i += 1;
      else if (char === quote) quote = null;
    } else if ((char === '"' || char === "'") && (i === 0 || /[\s,[{:]/.test(text[i - 1]))) quote = char;
    else if (char === '#' && (i === 0 || /\s/.test(text[i - 1]))) return text.slice(0, i).trimEnd();
  }
  return text.trimEnd();
}

function plain(text) {
  if (/^"(?:[^"\\]|\\.)*"$/s.test(text)) return text.slice(1, -1).replace(/\\(.)/g, '$1');
  if (/^'(?:[^']|'')*'$/s.test(text)) return text.slice(1, -1).replaceAll("''", "'");
  return { true: true, false: false, null: null, '~': null, '': null }[text] ?? (['null', '~', ''].includes(text) ? null : text);
}

function flow(text, line) {
  let i = 0;
  const space = () => {
    while (/\s/.test(text[i] ?? '')) i += 1;
  };
  const scalar = (stops) => {
    space();
    const quote = /["']/.test(text[i] ?? '') ? text[i] : null;
    const start = i;
    if (quote) {
      i += 1;
      while (i < text.length && text[i] !== quote) i += text[i] === '\\' ? 2 : 1;
      i += 1;
    } else while (i < text.length && !stops.test(text[i])) i += 1;
    return plain(text.slice(start, i).trim());
  };
  const node = () => {
    space();
    if (text[i] === '[') {
      const list = [];
      for (i += 1; ; ) {
        space();
        if (text[i] === ']') break;
        if (i >= text.length) throw unreadable(line);
        list.push(node());
        space();
        if (text[i] === ',') i += 1;
        else if (text[i] !== ']') throw unreadable(line);
      }
      i += 1;
      return list;
    }
    if (text[i] === '{') {
      const map = Object.assign(Object.create(null), { [LINES]: {} });
      for (i += 1; ; ) {
        space();
        if (text[i] === '}') break;
        if (i >= text.length) throw unreadable(line);
        const key = String(scalar(/[:,}]/));
        space();
        map[LINES][key] = line;
        if (text[i] === ':') {
          i += 1;
          map[key] = node();
        } else map[key] = null;
        space();
        if (text[i] === ',') i += 1;
        else if (text[i] !== '}') throw unreadable(line);
      }
      i += 1;
      return map;
    }
    return scalar(/[,\]}]/);
  };
  const value = node();
  space();
  if (i < text.length) throw unreadable(line);
  return value;
}

/**
 * The part of YAML that workflow files use: maps, lists, block text, short lists. Anything else (anchors,
 * tags, tabs) throws instead of being guessed. Numbers stay text.
 */
export function parseYaml(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  // A hostile file could make the patterns here run for minutes on one endless line.
  const endless = lines.findIndex((line) => line.length > 20_000);
  if (endless !== -1) throw unreadable(endless + 1);
  let at = 0;

  const peek = () => {
    for (; at < lines.length; at += 1) {
      const content = lines[at].trimStart();
      if (content === '' || content.startsWith('#') || /^(?:---|%.*)\s*$/.test(lines[at])) continue;
      const indent = lines[at].length - content.length;
      if (lines[at].slice(0, indent).includes('\t')) throw unreadable(at + 1);
      return { indent, content };
    }
    return null;
  };

  const block = (style, parent) => {
    const raw = [];
    while (at < lines.length) {
      const indent = lines[at].length - lines[at].trimStart().length;
      if (lines[at].trim() !== '' && indent <= parent) break;
      raw.push(lines[at]);
      at += 1;
    }
    const first = raw.find((line) => line.trim() !== '') ?? '';
    const cut = first.length - first.trimStart().length;
    const body = raw.map((line) => line.slice(cut));
    return style === '|' ? body.join('\n') : body.join(' ');
  };

  const inline = (rest, parent) => {
    const line = at + 1;
    let value = withoutComment(rest);
    const style = /^([|>])[+-]?\d?[+-]?$/.exec(value);
    at += 1;
    if (style) return block(style[1], parent);
    if (/^[&*!]/.test(value)) throw unreadable(line);
    const open = () => (value.match(/[[{]/g) ?? []).length > (value.match(/[\]}]/g) ?? []).length;
    const isFlow = /^[[{]/.test(value) && !value.startsWith('{{');
    while (at < lines.length) {
      const next = peek();
      if (!next || !(isFlow ? open() : next.indent > parent)) break;
      value += ` ${withoutComment(next.content)}`;
      at += 1;
    }
    return isFlow ? flow(value, line) : plain(value);
  };

  const node = (indent, parent) => {
    const first = peek();
    if (/^-(?:\s|$)/.test(first.content)) {
      const list = [];
      for (let next = first; next && next.indent === indent && /^-(?:\s|$)/.test(next.content); next = peek()) {
        const rest = next.content.slice(1).trimStart();
        if (rest === '' || rest.startsWith('#')) {
          at += 1;
          const child = peek();
          list.push(child && child.indent > indent ? node(child.indent, indent) : null);
          continue;
        }
        const offset = indent + next.content.length - rest.length;
        if (KEY.test(withoutComment(rest)) || /^-\s/.test(rest)) {
          lines[at] = ' '.repeat(offset) + rest;
          list.push(node(offset, indent));
        } else list.push(inline(rest, indent));
      }
      return list;
    }
    if (!KEY.test(withoutComment(first.content))) return inline(first.content, parent);
    const map = Object.assign(Object.create(null), { [LINES]: {} });
    for (let next = first; next && next.indent === indent; next = peek()) {
      const match = KEY.exec(withoutComment(next.content));
      if (!match) throw unreadable(at + 1);
      const key = match[1] ?? match[2] ?? match[3];
      if (key === '<<') throw unreadable(at + 1);
      map[LINES][key] = at + 1;
      if (match[4]) {
        map[key] = inline(match[4], indent);
        continue;
      }
      at += 1;
      const child = peek();
      const nested = child && (child.indent > indent || (child.indent === indent && /^-(?:\s|$)/.test(child.content)));
      map[key] = nested ? node(child.indent, indent) : null;
    }
    return map;
  };

  const start = peek();
  if (!start) return null;
  const value = node(start.indent, -1);
  if (peek()) throw unreadable(at + 1);
  return value;
}
