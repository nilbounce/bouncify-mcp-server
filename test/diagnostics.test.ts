import { describe, it, expect } from 'vitest';
import { dnsHealth, resolveDomainHealth } from '../src/diagnostics.js';

function fakeDns(over: Record<string, unknown> = {}) {
  const mx: { exchange: string; priority: number }[] = over.mx ?? [{ exchange: 'gmail-smtp-in.l.google.com.', priority: 5 }];
  const txt: Record<string, string[][]> = over.txt ?? {
    'example.com': [['v=spf1 include:_spf.google.com ~all']],
    '_dmarc.example.com': [['v=DMARC1; p=none']],
    'google._domainkey.example.com': [['v=DKIM1; k=rsa; p=MIIB']],
  };
  return {
    resolveMx: async () => { if (over.mxError) throw new Error('ENODATA'); return mx; },
    resolveTxt: async (d: string) => { if (over.txtError) throw new Error('ENODATA'); return txt[d] ?? []; },
  } as any;
}

describe('dnsHealth (local fallback)', () => {
  it('full happy path: mx/provider/spf/dmarc/dkim/disposable/catch_all honesty', async () => {
    const h = await dnsHealth('example.com', fakeDns());
    expect(h.status).toBe('ok');
    expect(h.source).toBe('dns-local');
    expect(h.mx_records).toEqual(['gmail-smtp-in.l.google.com.']);
    expect(h.provider).toBe('Google Workspace');
    expect(h.provider_source).toBe('mx-heuristic');
    expect(h.spf).toContain('v=spf1');
    expect(h.dmarc).toContain('v=DMARC1');
    expect(h.dkim_common).toEqual(['google']);
    expect(h.disposable).toBe(false);
    expect(h.disposable_source).toBe('builtin-list');
    expect(h.catch_all_hint).toBeNull();
    expect(h.catch_all_note).toContain('SMTP probing');
  });

  it('disposable domain flagged from the builtin list', async () => {
    const h = await dnsHealth('mailinator.com', fakeDns({ mx: [{ exchange: 'mail.mailinator.com', priority: 10 }] }));
    expect(h.disposable).toBe(true);
    expect(h.provider).toBe('other/self-hosted (classified from MX host heuristic)');
  });

  it('no MX → status no_mx; total DNS failure → status error', async () => {
    const noMx = await dnsHealth('example.com', fakeDns({ mx: [] }));
    expect(noMx.status).toBe('no_mx');
    const dead = await dnsHealth('example.com', fakeDns({ mx: [], mxError: true, txtError: true }));
    expect(dead.status).toBe('error');
    expect(dead.spf).toBeNull();
    expect(dead.catch_all_hint).toBeNull();
  });

  it('microsoft + ESP classification heuristics', async () => {
    expect((await dnsHealth('a.com', fakeDns({ mx: [{ exchange: 'a-com.mail.protection.outlook.com', priority: 1 }] }))).provider).toBe('Microsoft 365');
    expect((await dnsHealth('a.com', fakeDns({ mx: [{ exchange: 'smtp.sendgrid.net', priority: 1 }] }))).provider).toContain('SendGrid');
  });
});

describe('resolveDomainHealth (endpoint-first, DNS-fallback-always)', () => {
  const dns = fakeDns();

  it('endpoint success → normalized passthrough (source endpoint)', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ status: 'ok', mx_records: ['mx1'], provider: 'X', spf: 'v=spf1 -all', dmarc: 'v=DMARC1; p=reject', dkim_common: ['s1'], disposable: false, catch_all_hint: true }), { status: 200 }) as unknown as Response) as any;
    const h = await resolveDomainHealth('example.com', { fetchImpl, dns, diagnosticsUrl: 'https://diag.test/dd' });
    expect(h.source).toBe('endpoint');
    expect(h.catch_all_hint).toBe(true);
    expect(h.mx_records).toEqual(['mx1']);
  });

  it('endpoint 404 (#NB-5903 not deployed — live-probed 2026-12-09) → DNS fallback', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ name: 'NotFound', code: 404 }), { status: 404 }) as unknown as Response) as any;
    const h = await resolveDomainHealth('example.com', { fetchImpl, dns, diagnosticsUrl: 'https://apiapp.bouncify.io/public/v1/domain-diagnostics' });
    expect(h.source).toBe('dns-local');
    expect(h.status).toBe('ok');
  });

  it('endpoint 429 (rate-limited) → DNS fallback', async () => {
    const fetchImpl = (async () => new Response('slow down', { status: 429 }) as unknown as Response) as any;
    const h = await resolveDomainHealth('example.com', { fetchImpl, dns });
    expect(h.source).toBe('dns-local');
  });

  it('endpoint network failure → DNS fallback', async () => {
    const fetchImpl = (async () => { throw new Error('ECONNREFUSED'); }) as any;
    const h = await resolveDomainHealth('example.com', { fetchImpl, dns });
    expect(h.source).toBe('dns-local');
  });

  it('endpoint non-JSON garbage → DNS fallback', async () => {
    const fetchImpl = (async () => new Response('<html>ok</html>', { status: 200 }) as unknown as Response) as any;
    const h = await resolveDomainHealth('example.com', { fetchImpl, dns });
    expect(h.source).toBe('dns-local');
  });

  it('endpoint catch_all_hint missing → null + explanatory note', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ status: 'ok', mx_records: ['mx1'] }), { status: 200 }) as unknown as Response) as any;
    const h = await resolveDomainHealth('example.com', { fetchImpl, dns });
    expect(h.catch_all_hint).toBeNull();
    expect(h.catch_all_note).toContain('did not provide');
  });
});
