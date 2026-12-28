// The only module that looks at values. Everything it returns is a name, a kind or a line number, with one exception:
// valuesToTry.

const TOKENS = [
  ['a private key', String.raw`-----BEGIN (?:OPENSSH |RSA |EC |DSA )?PRIVATE KEY-----(?:\\n|\\r|\s)+[A-Za-z0-9+/=]{40,}`],
  ['a GitHub token', String.raw`\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})`],
  ['a GitLab token', String.raw`\bglpat-[A-Za-z0-9_-]{20,}`],
  ['an AWS access key', String.raw`\b(?:AKIA|ASIA)[A-Z0-9]{16}\b`],
  ['a live Stripe key', String.raw`\b(?:sk|rk)_live_[A-Za-z0-9]{20,}`],
  ['an Anthropic key', String.raw`\bsk-ant-[A-Za-z0-9_-]{30,}`],
  ['an OpenAI key', String.raw`\bsk-(?:proj-|svcacct-)[A-Za-z0-9_-]{40,}`],
  ['an OpenRouter key', String.raw`\bsk-or-v1-[a-f0-9]{40,}`],
  ['a Google API key', String.raw`\bAIza[A-Za-z0-9_-]{35}`],
  ['a Slack token', String.raw`\bxox[abeoprs]-[A-Za-z0-9-]{20,}`],
  ['an npm token', String.raw`\bnpm_[A-Za-z0-9]{36}\b`],
  ['a SendGrid key', String.raw`\bSG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{30,}`],
  ['a Resend key', String.raw`\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}`],
  ['a Telegram bot token', String.raw`\b\d{8,10}:AA[A-Za-z0-9_-]{32,}`],
  ['a personal PostHog key', String.raw`\bphx_[A-Za-z0-9]{30,}`],
];

/**
 * A picture or an archive written as text is a long run of letters, and somewhere in it stands "AIza" or "ghp_" by
 * chance. A key never has such a run on both of its sides.
 */
const BLOB = 48;
const insideBlob = (text, index, length) => /^[A-Za-z0-9+/=]*$/.test(text.slice(Math.max(0, index - BLOB), index)) && index >= BLOB && /^[A-Za-z0-9+/=]{48}/.test(text.slice(index + length, index + length + BLOB));

const ANY_TOKEN = new RegExp(TOKENS.map(([, source], i) => `(?<k${i}>${source})`).join('|'), 'g');
const PLACEHOLDER =
  /(?:^|[^a-z0-9])(?:your|change.?me|example|placeholder|dummy|sample|replace|insert|todo|fake|redacted|test|testing|dev|development|local|localhost)|x{4,}|\*{3,}|\.{3}|example$/i;
const REFERENCE = /^(?:\$|<|\[[^\]]*\]$|\{\{|%|process\.env|import\.meta|secrets\.|env\.|op:\/\/|vault:)/;
const COMMON = /^(?:postgres|password|secret|admin|root|user|true|false|null|undefined|none|yes|no)$/i;
const PUBLIC_NAME = /^(?:VITE|NEXT_PUBLIC|PUBLIC|EXPO_PUBLIC|REACT_APP|NUXT_PUBLIC)_|PUBLIC|PUBKEY/i;
const SECRET_NAME =
  /(?:^|_)(?:SECRET|TOKEN|PASSWORD|PASSWD|PASS|PASSPHRASE|APIKEY|CREDENTIALS?)(?:_|$)|(?:^|_)KEY$|(?:^|_)(?:API|PRIVATE|ACCESS|SIGNING|ENCRYPTION|MASTER|AUTH)_KEY(?:_|$)/i;
const SETTING_ABOUT_A_SECRET = /_(?:TTL|EXPIRY|EXPIRES?(?:_IN)?|URL|URI|PATH|FILE|DIR|NAME|ID|LENGTH|HEADER|COUNT|ENABLED|PREFIX|MS|SECONDS)$/i;
const LOCAL_HOST = /^(?:localhost|127\.|0\.0\.0\.0|\[::1\]|host\.docker\.internal|[a-z0-9_-]+(?::|\/|$))/i;

export function isSecretName(name) {
  return SECRET_NAME.test(name) && !PUBLIC_NAME.test(name) && !SETTING_ABOUT_A_SECRET.test(name);
}

/** 'empty' | 'reference' | 'placeholder' | 'filled': the value itself never leaves this module. */
export function classifyValue(raw) {
  const value = raw.trim().replace(/^(["'`])(.*)\1$/, '$2').trim();
  if (value === '') return 'empty';
  if (REFERENCE.test(value)) return 'reference';
  if (value.length < 8 || /^\d+$/.test(value) || COMMON.test(value)) return 'placeholder';
  if (PLACEHOLDER.test(value) || new Set(value).size < 5) return 'placeholder';
  // Keys that a provider issues are plain ASCII. Words in another script without a digit are a hint to the reader,
  // such as "придумай-пароль" in an example file (seen 2026-12-28).
  if (/[^\x00-\x7F]/.test(value) && !/\d/.test(value)) return 'placeholder';
  if (/^(?:\.{0,2}\/|https?:\/\/[^@]*$)/.test(value)) return 'reference';
  return 'filled';
}

function urlHoldsRemotePassword(value) {
  const match = /[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:([^\s@/]+)@([^\s"'`]+)/i.exec(value);
  return Boolean(match) && classifyValue(match[1]) === 'filled' && !LOCAL_HOST.test(match[2]);
}

/** A name is printed only when it cannot be a value put on the wrong side of the equals sign. */
export function safeKeyName(name) {
  const plain = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(name) && !new RegExp(ANY_TOKEN.source).test(name);
  return plain && (isSecretName(name) || name.length <= 24) ? name : 'an unnamed key';
}

/** A free name, of a server or a plugin: long ones full of digits may be a value in the wrong place. */
export function safeLabel(name) {
  return name.length > 80 || (name.length >= 20 && name.replace(/\D/g, '').length >= 5) ? '(unnamed)' : name;
}

function lineCounter(text) {
  let line = 1;
  let at = 0;
  return (index) => {
    for (; at < index; at += 1) if (text.charCodeAt(at) === 10) line += 1;
    return line;
  };
}

/** Known key formats anywhere in a text. */
export function findTokens(text) {
  const found = [];
  const lineAt = lineCounter(text);
  for (const match of text.matchAll(ANY_TOKEN)) {
    if (PLACEHOLDER.test(match[0]) || new Set(match[0]).size < 8 || insideBlob(text, match.index, match[0].length)) continue;
    const index = TOKENS.findIndex((_, i) => match.groups[`k${i}`] !== undefined);
    found.push({ line: lineAt(match.index), name: TOKENS[index][0] });
  }
  return found;
}

/** NAME=value lines: env files and shell profiles. */
export function findFilledKeys(text) {
  const found = [];
  text.split(/\r?\n/).forEach((content, i) => {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(content);
    if (!match) return;
    const value = match[2].replace(/\s+#.*$/, '');
    if (urlHoldsRemotePassword(value)) found.push({ line: i + 1, name: `${safeKeyName(match[1])} (an address with a password)` });
    else if (isSecretName(match[1]) && classifyValue(value) === 'filled') found.push({ line: i + 1, name: safeKeyName(match[1]) });
  });
  return found;
}

/** define('NAME', 'value') lines of a PHP settings file such as wp-config.php. */
export function findDefinedKeys(text) {
  const found = [];
  const lineAt = lineCounter(text);
  for (const match of text.matchAll(/\bdefine\s*\(\s*(['"])([A-Za-z_][A-Za-z0-9_]*)\1\s*,\s*(['"])((?:(?!\3)[^\n])*)\3/g)) {
    // The file that ships with the program says `password_here` and a sentence of plain words, in any language.
    const stock = /_here$/i.test(match[4]) || /^\p{L}+(?: \p{L}+){2,}$/u.test(match[4]);
    if (isSecretName(match[2]) && !stock && classifyValue(match[4]) === 'filled') found.push({ line: lineAt(match.index), name: safeKeyName(match[2]) });
  }
  return found;
}

/** Why a single string (an argument, a header, a permission rule) holds a secret, or null. */
export function secretKind(text, name = '') {
  const [token] = findTokens(text);
  if (token) return token.name;
  if (urlHoldsRemotePassword(text)) return 'an address with a password';
  if (name && (isSecretName(name.replaceAll('-', '_')) || /^authorization$/i.test(name))) {
    const value = text.replace(/^(?:Bearer|Basic|Token)\s+/i, '');
    return classifyValue(value) === 'filled' ? 'a literal value' : null;
  }
  for (const match of text.matchAll(/(?:^|[\s"'?&(])(?:--?)?([A-Za-z][A-Za-z0-9_-]*)[=\s]["']?([^\s"'&]+)/g)) {
    if (isSecretName(match[1].replaceAll('-', '_')) && classifyValue(match[2]) === 'filled') return 'a literal value';
  }
  return null;
}

function entropy(value) {
  const counts = new Map();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  return -[...counts.values()].reduce((sum, n) => sum + (n / value.length) * Math.log2(n / value.length), 0);
}

const ASSIGNMENT = /\b([A-Z][A-Z0-9_]{2,60})\\?["']?\s*[=:]\s*\\?["']?([A-Za-z0-9_+/=.~-]{20,200})/g;

// `DISMISSED_KEY = 'banner-dismissed-v2'` names a storage slot, not a secret.
const looksLikeSlot = (name, value) => !/(?:API|PRIVATE|ACCESS|SECRET|SIGNING|ENCRYPTION|MASTER|AUTH)_KEY/.test(name) && /(?:^|_)KEY$/.test(name) && /^[a-z]+(?:[-_.][a-z0-9]{1,15})+$/i.test(value);

/** The name of an AWS key opens nothing alone. It counts when something that looks like its secret is near. */
const nearAwsSecret = (text, index) => (text.slice(Math.max(0, index - 400), index + 400).match(/(?<![A-Za-z0-9/+=])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/g) ?? []).some((word) => /[A-Z]/.test(word) && /[a-z]/.test(word) && /\d/.test(word));

/** The only place where values leave this module: for src/try.js, which asks their providers. */
export function valuesToTry(text, kinds) {
  return [...text.matchAll(ANY_TOKEN)].flatMap((match) => {
    const name = TOKENS[TOKENS.findIndex((_, i) => match.groups[`k${i}`] !== undefined)][0];
    return kinds.includes(name) && !PLACEHOLDER.test(match[0]) && new Set(match[0]).size >= 8 && !insideBlob(text, match.index, match[0].length) ? [{ name, value: match[0] }] : [];
  });
}

/**
 * Tells whether a value is one of the filled values of the given env files. The values stay inside this module:
 * what comes back can only be asked "is it one of them?".
 */
export function knownValues(texts) {
  const values = new Set();
  for (const text of texts) {
    for (const line of text.split(/\r?\n/)) {
      const value = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*=\s*(.*)$/.exec(line)?.[1].replace(/\s+#.*$/, '').trim().replace(/^(["'`])(.*)\1$/, '$2');
      if (value && classifyValue(value) === 'filled') values.add(value.slice(0, 200));
    }
  }
  return (value) => values.has(value);
}

/**
 * Free text such as a shell history or a session log, where most look-alikes are code. Names only.
 * `sure` is true for a token whose form a provider gave it, and for a value that `known` says is in use now. A name
 * with some value behind it is only a look-alike: a session log is full of test values and of constants in code.
 */
export function keysInFreeText(text, limit = text.length, known = () => false) {
  const found = [];
  for (const match of text.matchAll(ANY_TOKEN)) {
    if (match.index >= limit || PLACEHOLDER.test(match[0]) || new Set(match[0]).size < 8 || insideBlob(text, match.index, match[0].length)) continue;
    const name = TOKENS[TOKENS.findIndex((_, i) => match.groups[`k${i}`] !== undefined)][0];
    if (name !== 'an AWS access key' || nearAwsSecret(text, match.index)) found.push({ name, sure: true });
  }
  for (const match of text.matchAll(ASSIGNMENT)) {
    const [, name, value] = match;
    if (match.index >= limit || !isSecretName(name) || classifyValue(value) !== 'filled' || looksLikeSlot(name, value)) continue;
    if (/\d/.test(value) && /[A-Za-z]/.test(value) && entropy(value) >= 3.5) found.push({ name: safeKeyName(name), sure: known(value) });
  }
  return found;
}

export const findKeysInFreeText = (text, limit) => keysInFreeText(text, limit).map((key) => key.name);

const CODE = /^[A-Za-z_$][\w$]*(?:\??\.[\w$]+)+[;,)\]]*$|[([{]/;

/** For a line that an agent is going to read: rather hide one too many. */
export function mayHoldKey(line) {
  if (findTokens(line).length > 0 || findFilledKeys(line).length > 0 || secretKind(line) !== null) return true;
  for (const [, name, value] of line.matchAll(/([A-Za-z_][\w-]*)["'`]?\s*(?::|=>?)\s*["'`]?([^\s"'`,;]{8,})/g)) {
    const words = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replaceAll('-', '_');
    if (isSecretName(words) && classifyValue(value) === 'filled' && !CODE.test(value)) return true;
  }
  return findKeysInFreeText(line).length > 0;
}

const madeOfWords = (text) => text.split(/[-_.]/).every((part) => /^(?:[A-Za-z]{0,24}|\d{0,8}|[a-z]+\d{1,3}|[A-Z]{0,4}\d{1,3}[A-Za-z]{0,3})$/.test(part));
const looksRandom = (text) => text.length >= 16 && /[A-Za-z]/.test(text) && text.replace(/\D/g, '').length >= 2 && entropy(text) >= 3 && !madeOfWords(text);

/** For what an agent is going to read: long random text is a key until the opposite is known, whatever it is called. */
export function withoutRandom(text) {
  return withoutTokens(text).replace(/[A-Za-z0-9_+/=.~-]{16,}/g, (word) => {
    const mixed = /[A-Z]/.test(word) && /[a-z]/.test(word) && /\d/.test(word) && !/[-_.]/.test(word) && word.length >= 32;
    return mixed || word.split('/').some(looksRandom) ? '(hidden)' : word;
  });
}

/** The last gate before a finding leaves: a key put where a name belongs is not printed as that name. */
export function withoutTokens(text) {
  return text.replace(ANY_TOKEN, '(something that looks like a key)');
}

/** Which wanted names hold the same value in two env files. */
export function sameValues(first, second, wanted) {
  const read = (text) => new Map([...text.matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/gm)].filter(([, name, value]) => wanted(name) && value !== '').map(([, name, value]) => [name, value.replace(/^(["'])(.*)\1$/, '$2')]));
  const [a, b] = [read(first), read(second)];
  const both = [...a.keys()].filter((name) => b.has(name));
  return { compared: both.length, same: both.filter((name) => a.get(name) === b.get(name)).map(safeKeyName) };
}
