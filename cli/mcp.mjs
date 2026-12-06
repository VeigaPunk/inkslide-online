#!/usr/bin/env node
// Inkslide MCP server: the agent brief, the simulator and the diagnosis as MCP tools, so any
// MCP-capable agent can write and test tracks without OpenGame. Zero dependencies; stdio
// transport with one JSON-RPC 2.0 message per line. stdout carries protocol messages only.
//
// Client config (use the absolute path of this file):
//   {"command":"node","args":["/abs/path/to/inkslide/cli/mcp.mjs"]}

import { runTrack } from '../logic.js';
import { CHALLENGES } from '../src/challenges.js';
import { explain, report } from '../src/diagnose.js';
import { agentBrief } from '../src/prompt.js';
import { TRACKS } from '../src/tracks.js';

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'inkslide', title: 'Inkslide', version: '1.0.0' };
const INSTRUCTIONS = 'Inkslide is a track toy: a rider slides down lines you write as plain text. '
  + 'Call inkslide_brief first, write a track, then call inkslide_explain and fix what it reports until the ride meets the goal.';

const TRACK_ARG = {
  type: 'string',
  description: 'The whole track text, one statement per line: inkslide 1, name, author, start, flag, ink, speed, pencil, # comments.',
};
const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

const TOOLS = [
  {
    name: 'inkslide_brief',
    title: 'Inkslide brief',
    description: 'Returns the Inkslide agent brief as plain text: the track format (lines, polylines, arcs, curves), '
      + 'the physics with exact numbers, building tips and one challenge card. Read it before writing a track. '
      + 'Without a challenge the goal is any track that reaches the flag or survives the full ride.',
    inputSchema: {
      type: 'object',
      properties: {
        challenge: {
          type: 'string',
          enum: CHALLENGES.map((c) => c.id),
          description: 'Optional challenge card: ' + CHALLENGES.map((c) => c.id + ' (' + c.blurb + ')').join(' '),
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    run: brief,
  },
  {
    name: 'inkslide_simulate',
    title: 'Ride a track',
    description: 'Rides a track and returns the summary JSON: phase, result, rideTick, track (lines, ink, speed, pencil, flag), '
      + 'stats (time, distance, topSpeed, airtime, loops, gaps, lines, pencilPassed), end (reason, detail, x, y, tick) and errors with line numbers. '
      + 'The physics is deterministic, so the same text always gives the same summary. Use inkslide_explain to find out why a ride failed.',
    inputSchema: { type: 'object', properties: { track: TRACK_ARG }, required: ['track'], additionalProperties: false },
    annotations: READ_ONLY,
    run: ({ track }) => JSON.stringify(runTrack(track)),
  },
  {
    name: 'inkslide_explain',
    title: 'Explain a ride',
    description: 'Rides a track and returns a diagnosis as plain text: the verdict, the summary JSON, a timeline of events with ticks and positions, '
      + 'the speed at the end, the closest approach to the flag, the crash or stall details with the source line, lint warnings '
      + '(seams, sharp bends, start and flag placement, duplicates), an ASCII map of the track and the ride, and one or two next steps. '
      + 'Call it after every change to the track.',
    inputSchema: { type: 'object', properties: { track: TRACK_ARG }, required: ['track'], additionalProperties: false },
    annotations: READ_ONLY,
    run: ({ track }) => explain(report(track)),
  },
  {
    name: 'inkslide_example',
    title: 'Example tracks',
    description: 'Without an id, lists the bundled example tracks as JSON (id, name, lines, end reason). '
      + 'With an id, returns that track\'s text, a tested starting point to read or modify.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', enum: TRACKS.map((t) => t.id), description: 'Example track id from the list, e.g. 01-loop.' } },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    run: example,
  },
];

// A failure the calling model can fix; reported as a tool result with isError.
class ToolError extends Error {}

function brief({ challenge }) {
  if (challenge !== undefined && !CHALLENGES.some((c) => c.id === challenge)) {
    throw new ToolError('unknown challenge "' + challenge + '"; use one of: ' + CHALLENGES.map((c) => c.id).join(', '));
  }
  return [
    agentBrief(challenge),
    'TESTING WITH THIS SERVER\n\nCall inkslide_explain with the whole track text after every change: it rides the track and says what happened, '
      + 'where, and what to try next. inkslide_simulate returns only the summary JSON. inkslide_example lists tested example tracks.',
  ];
}

let exampleList = null;

function example({ id }) {
  if (id === undefined) {
    exampleList = exampleList || TRACKS.map((t) => {
      const s = runTrack(t.text);
      return { id: t.id, name: s.track.name, lines: s.track.lines, end: s.end.reason };
    });
    return JSON.stringify(exampleList, null, 2);
  }
  const track = TRACKS.find((t) => t.id === id);
  if (!track) throw new ToolError('unknown example id "' + id + '"; use one of: ' + TRACKS.map((t) => t.id).join(', '));
  return track.text;
}

function checkArgs(tool, args) {
  const schema = tool.inputSchema;
  for (const key of schema.required || []) {
    if (!Object.hasOwn(args, key)) throw new ToolError('missing argument "' + key + '": ' + schema.properties[key].description);
  }
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(schema.properties, key)) {
      throw new ToolError('unknown argument "' + key + '"; ' + tool.name + ' takes ' + (Object.keys(schema.properties).join(', ') || 'no arguments'));
    }
    if (typeof args[key] !== 'string') throw new ToolError('argument "' + key + '" must be a string');
  }
}

// ---------- JSON-RPC ----------

class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Protocol 2025-03-26 is the one version with JSON-RPC batches; a server speaking it must accept them.
const BATCH_VERSION = '2025-03-26';
let negotiated = null;

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function callTool(params) {
  if (!isObject(params) || typeof params.name !== 'string') throw new RpcError(-32602, 'Invalid params: tools/call needs a tool name');
  const tool = TOOLS.find((t) => t.name === params.name);
  if (!tool) throw new RpcError(-32602, 'Unknown tool: ' + params.name);
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!isObject(args)) throw new RpcError(-32602, 'Invalid params: arguments must be an object');
  try {
    checkArgs(tool, args);
    const text = tool.run(args);
    return { content: (Array.isArray(text) ? text : [text]).map((t) => ({ type: 'text', text: t })), isError: false };
  } catch (error) {
    if (!(error instanceof ToolError)) throw error;
    return { content: [{ type: 'text', text: error.message }], isError: true };
  }
}

function handle(method, params) {
  switch (method) {
    case 'initialize': {
      if (!isObject(params) || typeof params.protocolVersion !== 'string') throw new RpcError(-32602, 'Invalid params: initialize needs protocolVersion');
      const version = PROTOCOL_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0];
      negotiated = version;
      return { protocolVersion: version, capabilities: { tools: {} }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS };
    }
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: TOOLS.map(({ run, ...tool }) => tool) };
    case 'tools/call':
      return callTool(params);
    default:
      throw new RpcError(-32601, 'Method not found: ' + method);
  }
}

// The response to one message, or null when none is due (notifications, responses).
function answer(msg, inBatch) {
  const hasId = isObject(msg) && (typeof msg.id === 'string' || (typeof msg.id === 'number' && Number.isFinite(msg.id)));
  if (!isObject(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    // Responses to requests this server never sends are ignored.
    if (isObject(msg) && msg.jsonrpc === '2.0' && hasId && ('result' in msg || 'error' in msg)) return null;
    return { jsonrpc: '2.0', id: hasId ? msg.id : null, error: { code: -32600, message: 'Invalid Request' } };
  }
  if (!('id' in msg)) return null; // notifications (initialized, cancelled, ...) need no answer
  if (!hasId) return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request: id must be a string or a number' } };
  if (inBatch && msg.method === 'initialize') {
    return { jsonrpc: '2.0', id: msg.id, error: { code: -32600, message: 'Invalid Request: initialize cannot be part of a batch' } };
  }
  try {
    return { jsonrpc: '2.0', id: msg.id, result: handle(msg.method, msg.params) };
  } catch (error) {
    const rpc = error instanceof RpcError;
    return { jsonrpc: '2.0', id: msg.id, error: { code: rpc ? error.code : -32603, message: rpc ? error.message : 'Internal error: ' + error.message } };
  }
}

function receive(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  if (!Array.isArray(msg)) {
    const res = answer(msg, false);
    if (res) send(res);
    return;
  }
  if (negotiated !== BATCH_VERSION) {
    send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request: batches need protocol version ' + BATCH_VERSION } });
    return;
  }
  if (msg.length === 0) {
    send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request: empty batch' } });
    return;
  }
  // One array of responses, in request order; a batch of notifications gets no reply at all.
  const out = msg.map((m) => answer(m, true)).filter((res) => res !== null);
  if (out.length) send(out);
}

let pending = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  pending += chunk;
  let nl;
  while ((nl = pending.indexOf('\n')) >= 0) {
    const line = pending.slice(0, nl).replace(/\r$/, '');
    pending = pending.slice(nl + 1);
    if (line.trim()) receive(line);
  }
});
process.stdin.on('end', () => {
  if (pending.trim()) receive(pending);
});
