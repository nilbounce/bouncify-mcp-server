/**
 * check_domain_health data source (CHG-052 impact-analysis F-1):
 *  - Try the public domain-diagnostics endpoint first (no apikey, zero credits).
 *  - On ANY failure (404 — #NB-5903 not deployed yet / 429 rate-limit / 5xx / timeout / non-JSON),
 *    fall back to local DNS resolution so the keyless zero-credit promise is TRUE today.
 *  - HONESTY RULE: catch_all cannot be detected via DNS (needs SMTP probing) — it is reported
 *    as null with an explanatory note in DNS mode. Never infer what was not measured.
 */
import dnsPromises from 'node:dns/promises';

const USER_AGENT = 'bouncify-mcp-server/0.1.0';
export const DEFAULT_DIAGNOSTICS_URL = 'https://apiapp.bouncify.io/public/v1/domain-diagnostics';

const DKIM_SELECTORS = ['google', 'selector1', 'selector2', 'k1', 's1', 'mail', 'dkim', 'default', 'mte1', 'mte2'];

/** Small curated list of well-known disposable domains — explicitly NOT exhaustive (disposable_source discloses this). */
const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com', 'guerrillamail.com', '10minutemail.com', 'temp-mail.org', 'yopmail.com',
  'trashmail.com', 'throwawaymail.com', 'sharklasers.com', 'getnada.com', 'dispostable.com',
  'maildrop.cc', 'fakeinbox.com', 'tempr.email', 'mohmal.com', 'emailondeck.com',
]);

export interface DomainHealth {
  domain: string;
  status: 'ok' | 'no_mx' | 'error';
  source: 'endpoint' | 'dns-local';
  mx_records?: string[];
  provider?: string;
  provider_source?: 'mx-heuristic' | 'endpoint';
  spf?: string | null;
  dmarc?: string | null;
  dkim_common?: string[];
  disposable?: boolean;
  disposable_source?: 'builtin-list' | 'endpoint';
  catch_all_hint?: boolean | null;
  catch_all_note?: string;
  notes?: string[];
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
interface DnsLike {
  resolveMx: (domain: string) => Promise<{ exchange: string; priority: number }[]>;
  resolveTxt: (domain: string) => Promise<string[][]>;
}

const MISSING = Symbol('missing');

function classifyProvider(mxHosts: string[]): string {
  const hosts = mxHosts.map((h) => h.toLowerCase());
  const has = (needle: string) => hosts.some((h) => h.includes(needle));
  if (has('google.com') || has('googlemail.com')) return 'Google Workspace';
  if (has('outlook.com') || has('protection.outlook.com') || has('hotmail.com')) return 'Microsoft 365';
  if (has('zoho')) return 'Zoho Mail';
  if (has('yandex')) return 'Yandex Mail';
  if (has('protonmail') || has('proton.me')) return 'Proton Mail';
  if (has('mailgun') || has('sendgrid') || has('amazonses') || has('ses.amazonaws')) return 'Transactional ESP (Mailgun/SendGrid/SES)';
  if (has('mimecast') || has('proofpoint') || has('barracuda')) return 'Email security gateway (Mimecast/Proofpoint/Barracuda)';
  return 'other/self-hosted (classified from MX host heuristic)';
}

async function firstTxt(dns: DnsLike, name: string, prefix: string): Promise<string | null> {
  try {
    const records = await dns.resolveTxt(name);
    const hit = records.map((r) => r.join('')).find((r) => r.toLowerCase().startsWith(prefix));
    return hit ?? null;
  } catch {
    return null;
  }
}

export async function dnsHealth(domain: string, dns: DnsLike = dnsPromises as unknown as DnsLike): Promise<DomainHealth> {
  const notes: string[] = [];
  let mx: { exchange: string; priority: number }[] = [];
  try {
    mx = await dns.resolveMx(domain);
  } catch {
    notes.push('No MX records found (or DNS lookup failed).');
  }
  mx.sort((a, b) => a.priority - b.priority);
  const mxHosts = mx.map((m) => m.exchange);

  const spf = await firstTxt(dns, domain, 'v=spf1');
  const dmarc = await firstTxt(dns, `_dmarc.${domain}`, 'v=dmarc1');

  const dkimFound: string[] = [];
  for (const selector of DKIM_SELECTORS) {
    const hit = await firstTxt(dns, `${selector}._domainkey.${domain}`, 'v=dkim1');
    if (hit) dkimFound.push(selector);
  }
  if (dkimFound.length === 0) notes.push('No DKIM public key found among the common selectors probed — DKIM may still exist under a custom selector.');

  const lower = domain.toLowerCase();
  const disposable = DISPOSABLE_DOMAINS.has(lower);

  const status: DomainHealth['status'] = mxHosts.length > 0 ? 'ok' : notes.length > 0 && spf === null && dmarc === null ? 'error' : 'no_mx';

  return {
    domain,
    status,
    source: 'dns-local',
    mx_records: mxHosts,
    provider: mxHosts.length > 0 ? classifyProvider(mxHosts) : undefined,
    provider_source: mxHosts.length > 0 ? 'mx-heuristic' : undefined,
    spf,
    dmarc,
    dkim_common: dkimFound,
    disposable,
    disposable_source: 'builtin-list',
    catch_all_hint: null,
    catch_all_note: 'catch-all detection requires SMTP probing; not performed by this tool.',
    ...(notes.length > 0 ? { notes } : {}),
  };
}

function normalizeEndpoint(payload: Record<string, unknown>, domain: string): DomainHealth {
  const out: DomainHealth = {
    domain,
    status: (payload.status === 'ok' || payload.status === 'no_mx' || payload.status === 'error'
      ? payload.status
      : 'ok') as DomainHealth['status'],
    source: 'endpoint',
  };
  const take = (key: string): unknown => (payload[key] === undefined ? MISSING : payload[key]);
  if (take('mx_records') !== MISSING && Array.isArray(payload.mx_records)) out.mx_records = payload.mx_records as string[];
  if (take('provider') !== MISSING && typeof payload.provider === 'string') {
    out.provider = payload.provider;
    out.provider_source = 'endpoint';
  }
  if (take('spf') !== MISSING) out.spf = (payload.spf as string | null) ?? null;
  if (take('dmarc') !== MISSING) out.dmarc = (payload.dmarc as string | null) ?? null;
  if (take('dkim_common') !== MISSING && Array.isArray(payload.dkim_common)) out.dkim_common = payload.dkim_common as string[];
  if (take('disposable') !== MISSING && typeof payload.disposable === 'boolean') {
    out.disposable = payload.disposable;
    out.disposable_source = 'endpoint';
  }
  if (take('catch_all_hint') !== MISSING && typeof payload.catch_all_hint === 'boolean') {
    out.catch_all_hint = payload.catch_all_hint;
  } else {
    out.catch_all_hint = null;
    out.catch_all_note = 'endpoint did not provide catch_all_hint; catch-all detection requires SMTP probing.';
  }
  return out;
}

export interface ResolveOptions {
  fetchImpl?: FetchLike;
  diagnosticsUrl?: string;
  timeoutMs?: number;
  dns?: DnsLike;
}

export async function resolveDomainHealth(domain: string, opts: ResolveOptions = {}): Promise<DomainHealth> {
  const url = opts.diagnosticsUrl ?? process.env.BOUNCIFY_DOMAIN_DIAGNOSTICS_URL ?? DEFAULT_DIAGNOSTICS_URL;
  const fetchImpl = opts.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(`${url}?domain=${encodeURIComponent(domain)}`, {
      headers: { 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 8000),
      redirect: 'error',
    });
    if (res.ok) {
      const payload: unknown = await res.json().catch(() => null);
      if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
        return normalizeEndpoint(payload as Record<string, unknown>, domain);
      }
    }
    // non-ok (404 today, 429 later, 5xx) or non-JSON → fall through to local DNS
  } catch {
    /* unreachable/timeout → fall through */
  }
  return dnsHealth(domain, opts.dns);
}
