/**
 * Drives one installed stdio entry over JSON-RPC and checks its tool list.
 *
 * Usage: node scripts/lib/smoke-stdio.mjs <bin> <tool-name>...
 *
 * stdin stays open until both replies have arrived: the stdio entry shuts down on EOF,
 * so closing it early would end the child before it answers tools/list. After the
 * replies, it ends stdin and requires exit 0 within 5 s.
 */

import { spawn } from 'node:child_process';

const [bin, ...expected] = process.argv.slice(2);
if (!bin || expected.length === 0) {
  process.stderr.write('usage: smoke-stdio.mjs <bin> <tool-name>...\n');
  process.exit(2);
}

const child = spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'] });
let stderrText = '';
let buffer = '';
const replies = new Map();
let exited = null;
let finish = null;

child.stderr.on('data', (chunk) => {
  stderrText += chunk;
});
child.stdout.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (line === '') continue;
    try {
      const msg = JSON.parse(line);
      if (msg && msg.id !== undefined) replies.set(msg.id, msg);
    } catch {
      // not JSON-RPC: ignore
    }
  }
});
child.on('exit', (code, signal) => {
  exited = { code, signal };
  if (finish) finish();
});
child.on('error', (err) => fail(`could not spawn ${bin}: ${err.code ?? err.name}`));

function fail(message) {
  process.stderr.write(`smoke-stdio: FAIL: ${message}\n`);
  if (stderrText) process.stderr.write(`--- child stderr ---\n${stderrText}\n`);
  child.kill('SIGKILL');
  process.exit(1);
}

const deadline = Date.now() + 30_000;

async function awaitReply(id, label) {
  while (!replies.has(id)) {
    if (exited) fail(`child exited early (code ${exited.code}, signal ${exited.signal}) before the ${label} reply`);
    if (Date.now() > deadline) fail(`no ${label} reply within 30 s`);
    await new Promise((r) => setTimeout(r, 25));
  }
  return replies.get(id);
}

function send(message) {
  child.stdin.write(`${JSON.stringify(message)}\n`);
}

send({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'smoke-tarball', version: '0.0.0' },
  },
});
const init = await awaitReply(1, 'initialize');
if (init.error) fail(`initialize returned an error: ${JSON.stringify(init.error)}`);
if (!init.result || typeof init.result.protocolVersion !== 'string' || typeof init.result.serverInfo !== 'object' || init.result.serverInfo === null) {
  fail(`initialize reply has no result with protocolVersion and serverInfo: ${JSON.stringify(init)}`);
}
send({ jsonrpc: '2.0', method: 'notifications/initialized' });
send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
const list = await awaitReply(2, 'tools/list');
const tools = list.result && Array.isArray(list.result.tools) ? list.result.tools : [];
if (tools.length === 0) fail('tools/list returned no tools');

const got = new Set(tools.map((t) => t.name));
const want = new Set(expected);
const missing = [...want].filter((n) => !got.has(n));
const extra = [...got].filter((n) => !want.has(n));
if (tools.length !== expected.length) {
  fail(`tools/list returned ${tools.length} rows, expected ${expected.length} (a duplicate or missing row)`);
}
if (missing.length > 0 || extra.length > 0) {
  fail(`tool set differs; missing: [${missing.join(', ')}] extra: [${extra.join(', ')}]`);
}

// The real entry shuts down only on stdin EOF; exiting before it is a failure, not a pass.
if (exited) fail(`child exited before stdin EOF (code ${exited.code}, signal ${exited.signal})`);
const closed = new Promise((resolve) => {
  finish = resolve;
  if (exited) resolve();
});
child.stdin.end();
const timer = setTimeout(() => fail('child did not exit within 5 s of stdin EOF'), 5000);
await closed;
clearTimeout(timer);
if (exited.code !== 0) fail(`child exited ${exited.code} (signal ${exited.signal}) after stdin EOF, expected 0`);

process.stdout.write(`ok ${tools.length}\n`);
process.exit(0);
