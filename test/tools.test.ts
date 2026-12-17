import { describe, it, expect } from 'vitest';
import { registerTools, errorResult } from '../src/tools.js';
import { UpstreamError, AUTH_CTA } from '../src/client.js';
import type { ToolDeps } from '../src/tools.js';

/** Minimal harness: registers tools into a capture map and drives handlers directly. */
function harness(deps: ToolDeps) {
  const handlers = new Map<string, (args: any, extra?: { signal?: AbortSignal }) => Promise<unknown>>();
  const fakeServer = {
    tool: (name: string, _d: string, _s: unknown, handler: (args: any, extra: { signal?: AbortSignal }) => Promise<unknown>) => {
      handlers.set(name, handler);
    },
  };
  registerTools(fakeServer as any, deps);
  return {
    call: (name: string, args: any) => handlers.get(name)!({ ...args }, { signal: undefined }) as Promise<{ isError?: boolean; content: { text: string }[] }>,
  };
}

const happyVerify = { email: 'a@b.com', result: 'deliverable', message: 'OK', success: true, disposable: false, role: false, free_email: true, accept_all: false, spamtrap: false, domain: 'b.com' };

describe('verify_email tool', () => {
  it('missing key returns the EXACT CR-mandated CTA string', async () => {
    const h = harness({ getClient: () => { throw new Error('client must not be called'); }, getApiKey: () => undefined });
    const r = await h.call('verify_email', { email: 'a@b.com' });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toBe(AUTH_CTA);
  });

  it('projects the CR wire shape incl. optional user passthrough', async () => {
    const client = { verifyEmail: async () => ({ ...happyVerify, user: 'a', extra_never_leaked: 1 }) };
    const h = harness({ getClient: () => client as any, getApiKey: () => 'KEY' });
    const r = await h.call('verify_email', { email: 'a@b.com' });
    const parsed = JSON.parse(r.content[0].text);
    expect(parsed.user).toBe('a');
    expect(parsed.extra_never_leaked).toBeUndefined();
    for (const k of ['email', 'result', 'message', 'domain', 'accept_all', 'role', 'free_email', 'disposable', 'spamtrap', 'success']) expect(k in parsed).toBe(true);
  });

  it('401 upstream renders the CTA verbatim', async () => {
    const client = { verifyEmail: async () => { throw new UpstreamError(401, 'AUTH', 'Invalid API key.', AUTH_CTA); } };
    const h = harness({ getClient: () => client as any, getApiKey: () => 'BAD' });
    const r = await h.call('verify_email', { email: 'a@b.com' });
    expect(r.content[0].text).toBe(AUTH_CTA);
  });
});

describe('bulk_status tool', () => {
  it('never zero-fills: preparing job shows only job_id+status', async () => {
    const client = { jobStatus: async () => ({ job_id: 'j9', status: 'preparing' }), baseUrl: 'https://api.bouncify.io' };
    const h = harness({ getClient: () => client as any, getApiKey: () => 'KEY' });
    const r = await h.call('bulk_status', { job_id: 'j9' });
    const parsed = JSON.parse(r.content[0].text);
    expect(parsed).toEqual({ job_id: 'j9', status: 'preparing' });
  });

  it('progress_pct only when total+verified present; download_endpoint on completed', async () => {
    const client = { jobStatus: async () => ({ job_id: 'j1', status: 'completed', total: 10, verified: 5 }), baseUrl: 'https://api.bouncify.io' };
    const h = harness({ getClient: () => client as any, getApiKey: () => 'KEY' });
    const r = await h.call('bulk_status', { job_id: 'j1' });
    const parsed = JSON.parse(r.content[0].text);
    expect(parsed.progress_pct).toBe(50);
    expect(parsed.download_endpoint).toContain('POST https://api.bouncify.io/v1/download?jobId=j1');
  });

  it('counts object passes through when present', async () => {
    const client = { jobStatus: async () => ({ job_id: 'j2', status: 'completed', total: 4, verified: 4, counts: { deliverable: 3, undeliverable: 1 } }), baseUrl: 'https://api.bouncify.io' };
    const h = harness({ getClient: () => client as any, getApiKey: () => 'KEY' });
    const parsed = JSON.parse((await h.call('bulk_status', { job_id: 'j2' })).content[0].text);
    expect(parsed.counts).toEqual({ deliverable: 3, undeliverable: 1 });
  });
});

describe('check_domain_health tool', () => {
  it('keyless + injected resolver returns health JSON', async () => {
    const h = harness({
      getClient: () => { throw new Error('client must not be called'); },
      getApiKey: () => undefined,
      resolveHealth: async (domain: string) => ({ domain, status: 'ok', source: 'dns-local', mx_records: ['gmail-smtp-in.l.google.com.'], provider: 'Google Workspace', provider_source: 'mx-heuristic', spf: 'v=spf1 include:_spf.google.com ~all', dmarc: 'v=DMARC1; p=none', dkim_common: ['google'], disposable: false, disposable_source: 'builtin-list', catch_all_hint: null, catch_all_note: 'catch-all detection requires SMTP probing; not performed by this tool.' }),
    });
    const r = await h.call('check_domain_health', { domain: 'gmail.com' });
    const parsed = JSON.parse(r.content[0].text);
    expect(parsed.status).toBe('ok');
    expect(parsed.catch_all_hint).toBeNull();
    expect(parsed.provider).toBe('Google Workspace');
  });
});

describe('estimate_list_cost tool', () => {
  it('keyless estimate works; balance_note references the CTA when requested without key', async () => {
    const h = harness({ getClient: () => { throw new Error('client must not be called'); }, getApiKey: () => undefined });
    const r = await h.call('estimate_list_cost', { email_count: 50000, currency: 'USD', check_balance: true });
    const parsed = JSON.parse(r.content[0].text);
    expect(parsed.currency).toBe('USD');
    expect(parsed.free_credits_applied).toBe(100);
    expect(parsed.balance).toBeNull();
    expect(parsed.balance_note).toContain('app.bouncify.io/register');
    expect(parsed.human_readable).toContain('100,000-credit pack'); // 49,900 billable → best-fit 100K
  });

  it('check_balance passthrough nests credits_info like the live /v1/info wire', async () => {
    const client = { info: async () => ({ credits_info: { credits_remaining: 5, payg_credit: 5, subscription_credit: 0 } }) };
    const h = harness({ getClient: () => client as any, getApiKey: () => 'KEY' });
    const parsed = JSON.parse((await h.call('estimate_list_cost', { email_count: 10, currency: 'USD', check_balance: true })).content[0].text);
    expect(parsed.balance).toEqual({ credits_remaining: 5, payg_credit: 5, subscription_credit: 0, expires: 'never', topup_url: 'https://app.bouncify.io/buy-credits' });
  });

  it('balance failure is contained (no raw error echo)', async () => {
    const client = { info: async () => { throw new Error('SECRETDETAILS'); } };
    const h = harness({ getClient: () => client as any, getApiKey: () => 'KEY' });
    const parsed = JSON.parse((await h.call('estimate_list_cost', { email_count: 10, currency: 'USD', check_balance: true })).content[0].text);
    expect(parsed.balance).toBeNull();
    expect(JSON.stringify(parsed)).not.toContain('SECRETDETAILS');
  });
});

describe('error discipline', () => {
  it('non-UpstreamError → generic contained message', async () => {
    const client = { verifyEmail: async () => { throw new Error('stack with SECRETKEY'); } };
    const h = harness({ getClient: () => client as any, getApiKey: () => 'KEY' });
    const r = await h.call('verify_email', { email: 'a@b.com' });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).not.toContain('SECRETKEY');
  });
});

describe('errorResult shape', () => {
  it('is MCP error envelope', () => {
    expect(errorResult('x')).toEqual({ isError: true, content: [{ type: 'text', text: 'x' }] });
  });
});
