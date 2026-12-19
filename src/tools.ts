/**
 * The curated 4-tool surface (CR §2.2 — bouncify-mcp-npm-and-directories).
 * Parity invariants from the hosted remote server (CHG-044):
 *  - status-dependent fields pass through ONLY when present upstream (never zero-filled);
 *  - success:false ships as HTTP 200 upstream → surfaced here as an actionable MCP error;
 *  - zero key/URL/email logging; exact CR-mandated 401 CTA string.
 */
import { z } from 'zod';
import { AUTH_CTA, BouncifyClient, UpstreamError } from './client.js';
import { resolveDomainHealth, type DomainHealth } from './diagnostics.js';
import { estimateListCost, renderEstimate, isCurrency, CURRENCIES, balanceUnavailableNote, type Currency, type ListCostEstimate } from './pricing.js';

export const toolDefs = [
  {
    name: 'verify_email',
    description: 'Verify a single email address with Bouncify (costs 1 credit per resolved result; "unknown" results cost 0 credits — billed credits are automatically refunded; requires BOUNCIFY_API_KEY). ' +
      'Returns the verdict of record. Interpretation guidance (Bouncify docs): apart from "undeliverable", ' +
      'do not reject "deliverable" / "accept all" / "unknown" addresses outright — treat risky ones carefully.',
    schema: {
      email: z.string().trim().min(3).max(320).describe('The email address to verify'),
    },
  },
  {
    name: 'check_domain_health',
    description: 'Check a domain\u2019s email health: MX records, sending provider (heuristic), SPF, DMARC, ' +
      'common DKIM selectors and a known-disposable-domain flag. FREE — requires no API key and spends zero credits. ' +
      'DNS-based; catch-all behaviour is not measured (reported as null).',
    schema: {
      domain: z.string().trim().min(3).max(253).regex(/^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)+$/, 'Must be a valid hostname (e.g. example.com)')
        .describe('The domain to inspect (e.g. gmail.com)'),
    },
  },
  {
    name: 'estimate_list_cost',
    description: 'Estimate the cost of verifying a list of emails against Bouncify\u2019s published pricing ' +
      '(pay-as-you-go packs and monthly subscriptions, USD/EUR/INR). FREE — works without an API key. ' +
      'Includes the 100 free credits every new account receives. Optional check_balance passthrough when BOUNCIFY_API_KEY is set.',
    schema: {
      email_count: z.number().int().min(1).max(100_000_000).describe('Number of emails in the list (1 credit = 1 unique email verified; duplicates in uploaded lists are de-duplicated before charge)'),
      currency: z.enum(CURRENCIES).optional().default('USD').describe('Pricing currency (default USD)'),
      check_balance: z.boolean().optional().default(false).describe('Also fetch the current credit balance (requires BOUNCIFY_API_KEY)'),
    },
  },
  {
    name: 'bulk_status',
    description: 'Get the status and progress of a Bouncify bulk verification job (requires BOUNCIFY_API_KEY). ' +
      'Fields appear as they become relevant (no totals while preparing; no result counts until done). ' +
      'When completed, download the CSV results via the Bouncify API (POST /v1/download?jobId=...); results are not inlined here.',
    schema: {
      job_id: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,64}$/, 'Invalid job_id format').describe('The job_id returned when the bulk list was submitted'),
    },
  },
] as const;

export interface ToolDeps {
  getClient: () => BouncifyClient;
  getApiKey: () => string | undefined;
  resolveHealth?: (domain: string) => Promise<DomainHealth>;
  estimate?: (emailCount: number, currency: Currency) => ListCostEstimate;
}

export function errorResult(message: string) {
  return { isError: true as const, content: [{ type: 'text' as const, text: message }] };
}

function okResult(text: string) {
  return { content: [{ type: 'text' as const, text }] };
}

type McpLike = {
  tool: (name: string, description: string, schema: unknown, handler: (args: any, extra: { signal?: AbortSignal }) => Promise<unknown>) => void;
};

export function registerTools(server: McpLike, deps: ToolDeps): void {
  const requireKey = (): string => {
    const key = deps.getApiKey();
    if (!key) throw new UpstreamError(0, 'MISSING_KEY', AUTH_CTA, AUTH_CTA);
    return key;
  };

  const guarded = (fn: (args: any, signal?: AbortSignal) => Promise<string>) =>
    async (args: any, extra: { signal?: AbortSignal }) => {
      try {
        return okResult(await fn(args, extra?.signal));
      } catch (err) {
        if (err instanceof UpstreamError) {
          // 401-class errors render the CR-mandated CTA string verbatim (no key/URL echo).
          if (err.code === 'AUTH' || err.code === 'MISSING_KEY') return errorResult(AUTH_CTA);
          return errorResult(`${err.message} — ${err.guidance}`);
        }
        return errorResult('Internal error processing Bouncify request. Retry shortly.');
      }
    };

  server.tool('verify_email', toolDefs[0].description, toolDefs[0].schema, guarded(async ({ email }, signal) => {
    const apiKey = requireKey();
    const r = await deps.getClient().verifyEmail(apiKey, email, { signal }) as Record<string, unknown>;
    const out: Record<string, unknown> = {
      email: (r.email as string) ?? email,
      result: r.result,
      message: r.message,
    };
    if (r.user !== undefined && r.user !== null) out.user = r.user;
    for (const k of ['domain', 'accept_all', 'role', 'free_email', 'disposable', 'spamtrap', 'success']) {
      if (r[k] !== undefined && r[k] !== null) out[k] = r[k];
    }
    return JSON.stringify(out, null, 2);
  }));

  server.tool('check_domain_health', toolDefs[1].description, toolDefs[1].schema, guarded(async ({ domain }) => {
    const health = deps.resolveHealth
      ? await deps.resolveHealth(domain)
      : await resolveDomainHealth(domain);
    return JSON.stringify(health, null, 2);
  }));

  server.tool('estimate_list_cost', toolDefs[2].description, toolDefs[2].schema, guarded(async (args) => {
    const { email_count, currency, check_balance } = args as { email_count: number; currency: Currency; check_balance: boolean };
    const estimate = (deps.estimate ?? estimateListCost)(email_count, isCurrency(currency) ? currency : 'USD');
    const out: Record<string, unknown> = { ...estimate, human_readable: renderEstimate(estimate) };
    if (check_balance) {
      const apiKey = deps.getApiKey();
      if (!apiKey) {
        out.balance = null;
        out.balance_note = balanceUnavailableNote();
      } else {
        try {
          const r = await deps.getClient().info(apiKey) as { credits_info?: Record<string, unknown> };
          const info = r && typeof r.credits_info === 'object' && r.credits_info !== null ? r.credits_info : (r as Record<string, unknown>);
          out.balance = {
            credits_remaining: info.credits_remaining,
            payg_credit: info.payg_credit,
            subscription_credit: info.subscription_credit,
            expires: 'never',
            topup_url: 'https://app.bouncify.io/buy-credits',
          };
        } catch {
          out.balance = null;
          out.balance_note = 'Balance lookup failed — check BOUNCIFY_API_KEY and retry.';
        }
      }
    }
    return JSON.stringify(out, null, 2);
  }));

  server.tool('bulk_status', toolDefs[3].description, toolDefs[3].schema, guarded(async ({ job_id }, signal) => {
    const apiKey = requireKey();
    const r = await deps.getClient().jobStatus(apiKey, job_id, { signal }) as Record<string, unknown>;
    // Status-dependent fields pass through ONLY when present upstream (never zero-filled — CHG-044 review F-2).
    const out: Record<string, unknown> = { job_id: (r.job_id as string) ?? (r.id as string) ?? job_id, status: r.status };
    for (const k of ['total', 'verified', 'pending', 'results', 'credit_error', 'counts']) {
      if (r[k] !== undefined && r[k] !== null) out[k] = r[k];
    }
    const total = out.total; const verified = out.verified;
    if (typeof total === 'number' && typeof verified === 'number' && total > 0) {
      out.progress_pct = Math.round((verified / total) * 1000) / 10;
    }
    if (out.status === 'completed') {
      out.download_endpoint = `POST ${deps.getClient().baseUrl}/v1/download?jobId=${encodeURIComponent(String(out.job_id))} with your apikey (filterResult: deliverable|undeliverable|accept_all|unknown).`;
    }
    return JSON.stringify(out, null, 2);
  }));
}
