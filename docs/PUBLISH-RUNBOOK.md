# npm Publish Runbook — @bouncify/mcp-server (operator-gated)

Publishing is **operator-gated**: this workspace session has no npm credentials by
design. Everything below is executable by anyone with npm publish rights to the
`@bouncify` scope.

## One-time setup

1. Create/verify the npm organization `@bouncify` (npmjs.com → Add Org, or `npm org create @bouncify`).
2. Grant the publishing identity (human or CI token) access: `npm access grant read-write @bouncify:developers <user|team>`.
3. First publish must be `--access public` (scoped packages default to restricted):

```bash
npm publish --access public
```

## Pre-publish verification (already green at 0.1.0, re-run per release)

```bash
npm install && npm run build   # tsc, exit 0
npm test                       # 51/51 vitest
npm run handshake              # stdio JSON-RPC proof vs dist/
npm publish --dry-run          # inspect tarball: dist/ + README.md + LICENSE + package.json only
```

## Publish steps

```bash
git pull origin main           # publish from a clean, tagged checkout
git tag v0.1.0 && git push origin v0.1.0
npm publish --access public
npm view @bouncify/mcp-server version   # confirm propagation
```

## Post-publish smoke (from a scratch directory)

```bash
npx -y @bouncify/mcp-server --help          # CLI banner
BOUNCIFY_API_KEY="" npx -y @bouncify/mcp-server   # then drive tools/list via MCP Inspector:
npx -y @modelcontextprotocol/inspector npx -y @bouncify/mcp-server
```

Expected: 4 tools listed (`verify_email`, `check_domain_health`, `estimate_list_cost`,
`bulk_status`); `check_domain_health` answers without a key; `verify_email` without a
key returns the signup guidance (CTA → https://app.bouncify.io/register).

## Where the results surface

- npm page: https://www.npmjs.com/package/@bouncify/mcp-server (README renders; repository links back to GitHub)
- Directory submissions: `docs/directories/SUBMISSION-CHECKLIST.md`
