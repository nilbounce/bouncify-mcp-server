# @bouncify/mcp-server

Open-source [Model Context Protocol](https://modelcontextprotocol.io) server for
[Bouncify](https://bouncify.io) email verification. Runs locally over stdio —
works with Claude Desktop, Cursor, Windsurf, and any MCP client — with a free,
keyless domain-health checker and pricing estimator included.

```bash
npx -y @bouncify/mcp-server
```

> Prefer the hosted remote endpoint? Bouncify also runs a remote MCP server at
> `https://mcp.bouncify.io/mcp` (Bearer auth) for cloud Connectors — see
> [Local vs remote](#local-vs-remote) below. Both surfaces read the same
> Bouncify account and the same public REST API, so results never diverge.

## Tools

| Tool | API key needed? | Credits | What it does |
|---|---|---|---|
| `verify_email` | **Yes** | 1 / resolved result; unknown → 0 credits (auto-refunded) | Verifies a single email address; returns the verdict of record (`deliverable`, `undeliverable`, `accept_all`, `unknown`, `do_not_mail`) with detail flags (disposable, role, free provider, spamtrap). |
| `check_domain_health` | No — **free** | **0** | MX records, sending-provider heuristic, SPF, DMARC, common DKIM selectors, known-disposable-domain flag for a domain. DNS-based; catch-all behaviour is not measured (reported as `null`). |
| `estimate_list_cost` | No — **free** | **0** | Estimates verification cost for a list against the published pricing (pay-as-you-go packs + monthly subscriptions, USD/EUR/INR), including the 100 free credits every new account receives. Optional credit-balance passthrough when a key is set. |
| `bulk_status` | **Yes** | 0 | Progress of a bulk verification job (submitted via the Bouncify API or dashboard). Status-dependent fields appear only when meaningful. |

No `verify_email`/`bulk_status` key yet? Sign up at
**[https://app.bouncify.io/register](https://app.bouncify.io/register)** —
every new account gets **100 free non-expiring credits**. No credit card required.

## Setup

### Claude Desktop

Add to `claude_desktop_config.json` (*Settings → Developer → Edit Config*):

```json
{
  "mcpServers": {
    "bouncify": {
      "command": "npx",
      "args": ["-y", "@bouncify/mcp-server"],
      "env": { "BOUNCIFY_API_KEY": "<YOUR_API_KEY>" }
    }
  }
}
```

### Cursor

Add `.cursor/mcp.json` in your workspace (or use the equivalent global config):

```json
{
  "mcpServers": {
    "bouncify": {
      "command": "npx",
      "args": ["-y", "@bouncify/mcp-server"],
      "env": { "BOUNCIFY_API_KEY": "<YOUR_API_KEY>" }
    }
  }
}
```

### Windsurf / other stdio MCP clients

Same shape: `command: npx`, `args: ["-y", "@bouncify/mcp-server"]`,
`env: { BOUNCIFY_API_KEY: ... }`.

### Configuration

| Env var | Purpose |
|---|---|
| `BOUNCIFY_API_KEY` | API key from the [Bouncify dashboard](https://app.bouncify.io/register). CLI flag `--api-key` also accepted (never logged). |
| `BOUNCIFY_API_BASE_URL` | Override the API base URL (default `https://api.bouncify.io`). |
| `BOUNCIFY_DOMAIN_DIAGNOSTICS_URL` | Override the domain-diagnostics endpoint (default `https://apiapp.bouncify.io/public/v1/domain-diagnostics`). |

`--http` serves the same tools over stateless Streamable HTTP on
`http://127.0.0.1:3020/mcp` (loopback bind; `--port` to change; `/healthz` for liveness).

## API key handling & privacy

- The key travels only as the `apikey` query parameter over HTTPS to
  `api.bouncify.io` — never in logs, error text, or tool output (redacted defensively).
- This server logs nothing: no URLs, query strings, headers, or email contents.
  Stdout is reserved for the MCP protocol; startup notes go to stderr.
- `check_domain_health` resolves DNS from your machine (or the public diagnostics
  endpoint) and does not touch your Bouncify account.
- No enforcement is re-implemented client-side: auth, credits, and rate limits stay
  server-side (documented limit: 120 requests/minute per key).

## Local vs remote

| | `@bouncify/mcp-server` (this package, stdio) | `https://mcp.bouncify.io/mcp` (hosted remote) |
|---|---|---|
| Auth | `BOUNCIFY_API_KEY` env (your machine) | Bearer token (your key) |
| Tools | `verify_email`, `check_domain_health`, `estimate_list_cost`, `bulk_status` | `verify_email`, `verify_bulk_list`, `get_job_status`, `check_credits` |
| Free tools | `check_domain_health`, `estimate_list_cost` run keyless & zero-credit | — |
| Bulk submit | via Bouncify REST `POST /v1/bulk` (auto_verify) | `verify_bulk_list` tool |
| Credit balance | `estimate_list_cost` `check_balance: true` | `check_credits` tool |
| Runs where | Your machine (npx) | Bouncify cloud |

Both surfaces call the same `api.bouncify.io/v1` endpoints with your key, so a
given email always returns the same verdict on either.

## Pricing reference

Prices shown by `estimate_list_cost` come from the
[published pricing page](https://bouncify.io/pricing) (retrieved 2026-12-09):

- **Pay-as-you-go packs** (one-time, credits never expire) — USD: 3K $12 · 10K $24 · 30K $49 · 100K $119 · 200K $199 · 500K $379 · 1M $599 · 2M $999 (EUR and INR ladders published on the same page)
- **Monthly subscriptions** — USD: 10K $19 · 30K $39 · 100K $99 · 200K $159 · 500K $299 · 1M $479 (EUR equivalents on the page; no INR subscription tiers published)
- **100 free credits** on signup — subtracted first by the estimator.
- **0 credits on unknown verdicts** — Bounced/unknown verdicts cost 0 credits — credits billed on unknown results are automatically refunded (live billing policy, see the remote server's tools/list).

## Development

```bash
npm install
npm run build        # tsc → dist/
npm test             # vitest (51 tests: wire contracts, redaction, DNS fallback, pricing math)
npm run handshake    # stdio JSON-RPC initialize/tools-list/tools-call proof against dist/
npm publish --dry-run
```

Requires Node.js 18+. MIT licensed — see [LICENSE](LICENSE).

## Directory listings

Submission-ready manifests live in [`manifests/`](manifests/) (Smithery, Glama,
official MCP Registry `server.json`) and [`docs/`](docs/) (Claude Desktop and
Cursor snippets, submission checklist, publish runbook).
