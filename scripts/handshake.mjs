#!/usr/bin/env node
/**
 * stdio JSON-RPC handshake proof (CR acceptance criterion §3.2):
 * spawns the BUILT stdio server, performs initialize → tools/list → tools/call
 * (estimate_list_cost, keyless) → notifications/initialized, and asserts the
 * MCP shapes. Exit 0 = handshake verified. Run `npm run build` first.
 */
import { spawn } from 'node:child_process';

const child = spawn(process.execPath, ['dist/index.js'], {
  env: { ...process.env, BOUNCIFY_API_KEY: '' }, // deliberately keyless: proves keyless tools work
  stdio: ['pipe', 'pipe', 'pipe'],
});

let buf = '';
const pending = new Map();
let nextId = 1;

child.stdout.on('data', (d) => {
  buf += d.toString();
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.id != null && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    } catch { /* ignore non-JSON stdout noise */ }
  }
});

let stderrTail = '';
child.stderr.on('data', (d) => { stderrTail = (stderrTail + d.toString()).slice(-2000); });

function request(method, params) {
  const id = nextId++;
  const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
  return new Promise((resolve, reject) => {
    pending.set(id, resolve);
    child.stdin.write(payload);
    setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 15000);
  });
}

function fail(msg) {
  console.error('HANDSHAKE FAILED:', msg);
  console.error('server stderr tail:\n' + stderrTail);
  child.kill('SIGKILL');
  process.exit(1);
}

const assert = (cond, msg) => { if (!cond) fail(msg); };

try {
  const init = await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'handshake-proof', version: '0.0.1' },
  });
  assert(init.result?.serverInfo?.name === 'bouncify-mcp-server', `initialize serverInfo mismatch: ${JSON.stringify(init.result?.serverInfo)}`);

  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

  const list = await request('tools/list', {});
  const names = (list.result?.tools ?? []).map((t) => t.name).sort();
  assert(JSON.stringify(names) === JSON.stringify(['bulk_status', 'check_domain_health', 'estimate_list_cost', 'verify_email']), `tools/list mismatch: ${JSON.stringify(names)}`);

  const call = await request('tools/call', {
    name: 'estimate_list_cost',
    arguments: { email_count: 50000, currency: 'USD' },
  });
  assert(!call.result?.isError, `estimate_list_cost errored: ${JSON.stringify(call.result)}`);
  const text = call.result?.content?.[0]?.text ?? '';
  const parsed = JSON.parse(text);
  assert(parsed.email_count === 50000, 'estimate payload wrong');
  assert(parsed.free_credits_applied === 100, 'free credits missing');
  assert(parsed.payg?.total === 119, `expected $119 for 49.9K billable, got ${parsed.payg?.total}`);
  assert(String(text).includes('app.bouncify.io/register') || parsed.signup_url === 'https://app.bouncify.io/register', 'signup CTA missing');

  // keyed tool WITHOUT a key must show the CR-mandated CTA (error result, no network call)
  const guard = await request('tools/call', { name: 'verify_email', arguments: { email: 'test@example.com' } });
  assert(guard.result?.isError === true, 'verify_email without key should be an error result');
  assert(
    guard.result.content[0].text === 'Missing or invalid BOUNCIFY_API_KEY. Claim 100 free non-expiring credits at https://app.bouncify.io/register and export BOUNCIFY_API_KEY before invoking verification tools.',
    'CTA string mismatch: ' + guard.result.content[0].text,
  );

  console.log('HANDSHAKE OK: initialize + tools/list(4) + tools/call(estimate_list_cost) + keyless CTA guard — all asserted.');
  child.kill('SIGTERM');
  process.exit(0);
} catch (e) {
  fail(e?.message ?? String(e));
}
