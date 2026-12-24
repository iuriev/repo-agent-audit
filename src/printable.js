/** Names come from a foreign project: nothing in them may move the cursor or turn the text around. */
export function printable(text) {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, (char) => `\\u{${char.codePointAt(0).toString(16)}}`);
}
