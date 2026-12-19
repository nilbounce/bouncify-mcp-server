#!/usr/bin/env node
/**
 * @bouncify/mcp-server — CLI entrypoint.
 *
 * stdio is the default transport (Claude Desktop / Cursor / Windsurf / Smithery / npx):
 *   BOUNCIFY_API_KEY=... npx -y @bouncify/mcp-server
 *
 * Optional Streamable HTTP mode (stateless, loopback bind):
 *   npx -y @bouncify/mcp-server --http --port 3020
 *
 * Startup notes go to STDERR only — stdout is reserved for the MCP protocol stream.
 * The API key is NEVER echoed (not even redacted) in any startup output.
 */
import { makeDeps, runStdio, runHttp } from './server.js';
import { VERSION } from './version.js';

interface CliOptions {
  apiKey?: string;
  http: boolean;
  port: number;
  help: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = { http: false, port: 3020, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--api-key' || arg === '-k') {
      const val = argv[++i];
      if (!val) {
        process.stderr.write('--api-key requires a value\n');
        process.exit(2);
      }
      opts.apiKey = val;
    } else if (arg === '--http') {
      opts.http = true;
    } else if (arg === '--port') {
      const val = Number(argv[++i]);
      if (!Number.isInteger(val) || val < 1 || val > 65535) {
        process.stderr.write('--port requires an integer in 1..65535\n');
        process.exit(2);
      }
      opts.port = val;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      process.stderr.write(`Unknown argument: ${arg} (use --help)\n`);
      process.exit(2);
    }
  }
  return opts;
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stderr.write(
      [
        `bouncify-mcp-server v${VERSION} — Bouncify email verification MCP server`,
        '',
        'USAGE',
        '  bouncify-mcp [options]',
        '',
        'OPTIONS',
        '  --api-key, -k <key>   Bouncify API key (falls back to BOUNCIFY_API_KEY env)',
        '  --http                Serve Streamable HTTP (stateless) instead of stdio',
        '  --port <n>            HTTP port (default 3020, loopback bind only)',
        '  --help, -h            Show this help',
        '',
        'TOOLS',
        '  verify_email          1 credit per resolved result (unknown -> 0, auto-refunded) — requires API key',
        '  check_domain_health   FREE (DNS-based, no key, zero credits)',
        '  estimate_list_cost    FREE (published pricing, no key)',
        '  bulk_status           bulk job progress — requires API key',
        '',
        'SIGN UP: https://app.bouncify.io/register (100 free non-expiring credits)',
      ].join('\n') + '\n',
    );
    return;
  }

  const apiKey = opts.apiKey ?? process.env.BOUNCIFY_API_KEY;
  const deps = makeDeps(() => apiKey);

  process.stderr.write(`bouncify-mcp-server v${VERSION} ready (${opts.http ? 'http' : 'stdio'}; API key ${apiKey ? 'set' : 'not set — verify_email/bulk_status will show the signup guidance'})\n`);
  if (opts.http) {
    await runHttp(deps, opts.port);
  } else {
    await runStdio(deps);
  }
}

main().catch((err: unknown) => {
  process.stderr.write('bouncify-mcp-server failed to start.\n'); // never echo err (could contain env)
  process.exit(1);
});
