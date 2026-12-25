#!/usr/bin/env node
// The only eyes of the reading agent: a tool server (MCP over standard input) that reads one project and hides keys.
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { pluginFolders } from './collect/claude.js';
import { Project } from './collect/files.js';
import { Reader } from './collect/reader.js';

const text = { type: 'string' };
const TOOLS = [
  { name: 'list', description: 'Names of the project files. Files that hold keys are left out.', inputSchema: { type: 'object', properties: { part: { ...text, description: 'only names that contain this; plugin: lists the files of the installed plugins' } } } },
  { name: 'search', description: 'Lines that contain one of the words. Plain words, not patterns.', inputSchema: { type: 'object', properties: { words: { type: 'array', items: text }, part: { ...text, description: 'only in files whose name contains this; for a plugin its name as listed, plugin:<name>/' } }, required: ['words'] } },
  { name: 'read', description: 'Up to 250 numbered lines of one file.', inputSchema: { type: 'object', properties: { file: text, from: { type: 'integer', description: 'the first line, 1 when left out' } }, required: ['file'] } },
];

let reader;
function call(name, input) {
  if (!reader) {
    const project = new Project(process.env.CLAUDE_PROJECT_DIR || process.cwd());
    reader = new Reader(project, () => pluginFolders(project, homedir()));
  }
  const word = (value) => (typeof value === 'string' ? value : '');
  if (name === 'list') {
    const { files, more } = reader.list(word(input.part));
    return [...files, more > 0 ? `and ${more} more` : ''].join('\n');
  }
  if (name === 'search') {
    const { hits, more } = reader.search(Array.isArray(input.words) ? input.words.filter((w) => typeof w === 'string').slice(0, 20) : [], word(input.part));
    return [...hits, more ? 'and more: use rarer words' : '', hits.length === 0 ? 'nothing found' : ''].join('\n');
  }
  if (name === 'read') {
    const from = Number.isInteger(input.from) ? input.from : 1;
    const found = reader.read(word(input.file), from);
    return found ? `${found.lines.join('\n')}\n(${found.total} lines in all)` : 'There is no such file, or it may hold keys.';
  }
  return null;
}

function answer({ method, params = {} }) {
  if (method === 'initialize') return { result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'repo-agent-audit', version: '1' } } };
  if (method === 'ping') return { result: {} };
  if (method === 'tools/list') return { result: { tools: TOOLS.map((tool) => ({ ...tool, annotations: { readOnlyHint: true, openWorldHint: false } })) } };
  if (method === 'tools/call') {
    try {
      const said = call(params.name, params.arguments ?? {});
      if (said !== null) return { result: { content: [{ type: 'text', text: said }] } };
    } catch {
      // The reason could quote a file.
      return { result: { content: [{ type: 'text', text: 'This could not be read.' }], isError: true } };
    }
  }
  return { error: { code: -32601, message: 'Unknown' } };
}

createInterface({ input: process.stdin }).on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message?.id === undefined || typeof message.method !== 'string') return;
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, ...answer(message) })}\n`);
});
