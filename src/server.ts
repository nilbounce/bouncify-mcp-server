/**
 * MCP server assembly — stdio is the primary transport (Claude Desktop / Cursor / Windsurf /
 * Smithery / any MCP client). `--http` exposes the same 4-tool surface over Streamable HTTP
 * (stateless: one server+transport pair per POST, no sessions) for local/hostedHTTP use.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import http from 'node:http';
import { VERSION } from './version.js';
import { BouncifyClient } from './client.js';
import { registerTools, type ToolDeps } from './tools.js';

const INSTRUCTIONS =
  'Bouncify email verification tools. verify_email and bulk_status require the BOUNCIFY_API_KEY ' +
  'environment variable (claim 100 free non-expiring credits at https://app.bouncify.io/register). ' +
  'check_domain_health and estimate_list_cost are FREE and work without a key.';

export function buildServer(deps: ToolDeps): McpServer {
  const server = new McpServer({ name: 'bouncify-mcp-server', version: VERSION }, { instructions: INSTRUCTIONS });
  registerTools(server as unknown as Parameters<typeof registerTools>[0], deps);
  return server;
}

export function makeDeps(getApiKey: () => string | undefined): ToolDeps {
  const client = new BouncifyClient();
  return { getClient: () => client, getApiKey };
}

export async function runStdio(deps: ToolDeps): Promise<void> {
  const server = buildServer(deps);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stdio lives until the client disconnects; keep the process alive.
  await new Promise<void>(() => { /* never resolves on stdio */ });
}

export async function runHttp(deps: ToolDeps, port: number): Promise<void> {
  const httpServer = http.createServer(async (req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (req.method === 'GET' && pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, version: VERSION }));
      return;
    }
    // Stateless mode: POST /mcp only; GET/DELETE /mcp → 405 (parity with mcp-bouncify).
    if (req.method !== 'POST' || pathname !== '/mcp') {
      res.writeHead(405, { 'content-type': 'application/json', Allow: 'POST' });
      res.end(JSON.stringify({ error: 'Method Not Allowed — POST /mcp with a JSON-RPC body.' }));
      return;
    }
    let body: unknown;
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid JSON body.' }));
      return;
    }
    const server = buildServer(deps);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      transport.close();
      server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Internal error handling MCP request.' }));
      }
    }
  });
  await new Promise<void>((resolve) => httpServer.listen(port, '127.0.0.1', resolve));
  process.stderr.write(`bouncify-mcp-server ${VERSION} listening on http://127.0.0.1:${port}/mcp (stateless)\n`);
  await new Promise<void>(() => { /* until killed */ });
}
