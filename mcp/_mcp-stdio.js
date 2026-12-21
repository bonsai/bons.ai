'use strict';
/**
 * Minimal MCP stdio server helper.
 *
 * Speaks JSON-RPC 2.0 over stdin/stdout with newline-delimited messages, which is
 * what the MCP "stdio" transport expects. IMPORTANT: stdout is reserved for protocol
 * messages — all logging must go to stderr.
 */
const readline = require('readline');

const LATEST_PROTOCOL_VERSION = '2025-11-25';

function makeLogger(name) {
  return (...args) => {
    try {
      process.stderr.write(`[${name}] ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`);
    } catch {
      /* ignore logging failures */
    }
  };
}

function toToolResult(out) {
  if (out && typeof out === 'object' && Array.isArray(out.content)) return out;
  let text;
  if (out === undefined || out === null) text = '';
  else if (typeof out === 'string') text = out;
  else text = JSON.stringify(out, null, 2);
  return { content: [{ type: 'text', text }] };
}

/**
 * @param {object} options
 * @param {string} options.name        Server name reported to the client.
 * @param {string} [options.version]   Server version.
 * @param {Array<{name:string,description:string,inputSchema:object}>} options.tools
 * @param {(name:string, args:object) => Promise<any>} options.callTool
 */
function createServer(options) {
  const { name, tools = [], callTool } = options;
  const version = options.version || '1.0.0';
  const log = makeLogger(name);
  const serverInfo = { name, version };

  function send(message) {
    process.stdout.write(JSON.stringify(message) + '\n');
  }
  const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
  const replyError = (id, code, message, data) =>
    send({ jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } });

  async function handle(req) {
    switch (req.method) {
      case 'initialize': {
        const requested = req.params && req.params.protocolVersion;
        return {
          protocolVersion: typeof requested === 'string' ? requested : LATEST_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo,
        };
      }
      case 'ping':
        return {};
      // Notifications: no response is expected.
      case 'notifications/initialized':
      case 'notifications/cancelled':
      case 'notifications/roots/list_changed':
      case 'notifications/progress':
        return undefined;
      case 'tools/list':
        return {
          tools: tools.map((tool) => ({
            name: tool.name,
            description: tool.description || '',
            inputSchema: tool.inputSchema || { type: 'object', properties: {} },
          })),
        };
      case 'tools/call': {
        const params = req.params || {};
        const toolName = params.name;
        const args = params.arguments || {};
        const tool = tools.find((t) => t.name === toolName);
        if (!tool) {
          const err = new Error(`Unknown tool: ${toolName}`);
          err.code = -32602;
          throw err;
        }
        try {
          return toToolResult(await callTool(toolName, args));
        } catch (err) {
          const message = err && err.message ? err.message : String(err);
          log(`tool "${toolName}" failed:`, message);
          return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true };
        }
      }
      case 'resources/list':
        return { resources: [] };
      case 'resources/templates/list':
        return { resourceTemplates: [] };
      case 'prompts/list':
        return { prompts: [] };
      default: {
        const err = new Error(`Method not found: ${req.method}`);
        err.code = -32601;
        throw err;
      }
    }
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  /** Requests still being handled, so a shutdown can wait for their replies. */
  const pending = new Set();

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req;
    try {
      req = JSON.parse(trimmed);
    } catch (err) {
      log('ignoring invalid JSON on stdin:', err.message);
      return;
    }
    if (!req || req.jsonrpc !== '2.0' || typeof req.method !== 'string') return;
    const isNotification = req.id === undefined || req.id === null;
    const promise = handle(req)
      .then((result) => {
        if (isNotification || result === undefined) return;
        reply(req.id, result);
      })
      .catch((err) => {
        if (isNotification) {
          log(`notification "${req.method}" failed:`, err && err.message);
          return;
        }
        const code = typeof (err && err.code) === 'number' ? err.code : -32603;
        replyError(req.id, code, err && err.message ? err.message : String(err));
      })
      .finally(() => pending.delete(promise));
    pending.add(promise);
  });

  rl.on('close', () => {
    const inFlight = [...pending];
    if (inFlight.length === 0) {
      log('stdin closed, exiting');
      process.exit(0);
    }
    Promise.allSettled(inFlight).then(() => {
      log('stdin closed, exiting');
      process.exit(0);
    });
  });

  process.on('SIGTERM', () => process.exit(0));
  process.on('SIGINT', () => process.exit(0));

  log(`ready (stdio) tools=[${tools.map((t) => t.name).join(', ')}]`);
  return { log };
}

module.exports = { createServer, LATEST_PROTOCOL_VERSION };

