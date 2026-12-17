# Directory Submission Checklist — @bouncify/mcp-server

Operator/founder runbook. Checked against live directory requirements 2026-12-09 —
re-validate each step on the day you submit (schemas and forms change).

## 0. Prerequisites (npm)

- [ ] npm account with permission to the `@bouncify` scope (create org if absent: `npm org create @bouncify` or via npmjs.com → Add Organization).
- [ ] `npm publish` from a clean checkout (CI or local) — the package ships `dist/`, `README.md`, `LICENSE` (`files` in package.json; `prepare` script builds).
- [ ] Verify `npm publish --dry-run` output lists exactly 9–10 files and no `test/`, `scripts/`, or `manifests/` leakage.
- [ ] After publish: `npx -y @bouncify/mcp-server` from a scratch directory + `npm run handshake` equivalent (MCP Inspector) as smoke test.

## 1. Smithery (https://smithery.ai)

- [ ] Claim/submit: "Add server" → repo `nilbounce/bouncify-mcp-server`.
- [ ] Manifest: [`manifests/smithery.yaml`](../manifests/smithery.yaml) at repo root (Smithery scans the repo; if it wants the file at root, copy/symlink at submission time).
- [ ] Confirm their scanner accepts `configSchema` with `bouncifyApiKey` optional (per-tool requirement is documented in the property description).
- [ ] Post-submission: run their interactive probe; `check_domain_health` must respond WITHOUT a configured key.

## 2. Glama (https://glama.ai/mcp/servers)

- [ ] Submit via their "List your server" flow pointing at `nilbounce/bouncify-mcp-server` (auto-indexes from GitHub).
- [ ] [`manifests/glama.json`](../glama.json) is prepared metadata — paste into their form fields (maintainers, repository, homepage, categories `developer-tools` + `email`).
- [ ] Verify the listing page renders the README tool table.

## 3. Official MCP Registry (https://registry.modelcontextprotocol.io)

- [ ] Submit [`manifests/server.json`](../server.json) per the registry's publish flow (GitHub PR or API — check current process at https://github.com/modelcontextprotocol/registry).
- [ ] Re-validate `server.json` against the CURRENT registry schema (the `$schema` URL pins 2025-07-09; bump if a newer schema is required).
- [ ] Keep `version` in `server.json` packages entry in lockstep with the npm version on every release.
- [ ] The `remotes` entry advertises the hosted `https://mcp.bouncify.io/mcp` — only keep it while that endpoint is live (infra lane CHG-044 pending; remove or keep per operator decision).

## 4. Cursor Directory (https://cursor.com/directory)

- [ ] Submit a PR/entry to the Cursor Directory repo/form with name, repo link, and install command `npx -y @bouncify/mcp-server`.
- [ ] One-click deeplink: generate from [`docs/cursor-deeplink-template.json`](../cursor-deeplink-template.json) — URL-encode the config JSON (with `<YOUR_API_KEY>` placeholder, never a real key) into the template.
- [ ] Verify the deeplink opens Cursor's install dialog on a machine with Cursor installed.

## 5. Claude Desktop / Anthropic

- [ ] Claude Desktop uses local stdio config (no directory submission required) — [`docs/claude-desktop-config.json`](../claude-desktop-config.json) is the copy-paste snippet for users.
- [ ] Optional: include the snippet in the README (already done) and in Bouncify help docs.
- [ ] If Anthropic opens directory/connector submissions for stdio servers, reuse this checklist.

## 6. Release hygiene (every version bump)

- [ ] `package.json` version ↔ `server.json` version ↔ git tag in lockstep.
- [ ] `npm test` + `npm run handshake` green before publish.
- [ ] Update the pricing tiers in `src/pricing.ts` ONLY from the live bouncify.io/pricing page (re-stamp the retrieval date; keep tier labels per plan type).

## Zero-unsubstantiated-claims rule

Every listing description here states only: tool names, credit costs, the free/keyless
tools, the 100-free-credits signup fact, and MIT licensing. No accuracy percentages,
no comparative claims, no catch-all detection claims (the tool explicitly reports
`catch_all_hint: null`). Keep it that way in directory copy.
