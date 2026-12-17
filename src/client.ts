/**
 * BouncifyClient — thin client of the public Bouncify REST API (/v1).
 *
 * HARD RULES (parity with mcp-bouncify, CHG-044):
 *  - The key travels ONLY as the `apikey` query parameter over HTTPS.
 *  - ZERO logging: no URLs, query strings, headers, bodies, or keys are ever logged or echoed.
 *  - No enforcement re-implementation: auth/credits/rate-limits/IP-restrictions stay server-side.
 */
const DEFAULT_BASE_URL = 'https://api.bouncify.io';
const USER_AGENT = 'bouncify-mcp-server/0.1.0';
export const VERIFY_TIMEOUT_MS = 50000; // < 55s fetch timeout so server-side timeouts refund credits
const FETCH_TIMEOUT_MS = 55000;

export class UpstreamError extends Error {
  status: number;
  code: string;
  guidance: string;
  constructor(status: number, code: string, message: string, guidance: string) {
    super(message);
    this.name = 'UpstreamError';
    this.status = status;
    this.code = code;
    this.guidance = guidance;
  }
}

/** CR §2.1 mandates this exact actionable signup CTA for missing/invalid keys. */
export const AUTH_CTA =
  'Missing or invalid BOUNCIFY_API_KEY. Claim 100 free non-expiring credits at https://app.bouncify.io/register and export BOUNCIFY_API_KEY before invoking verification tools.';

export const GUIDANCE = {
  CREDITS: 'Insufficient verification credits — top up at https://app.bouncify.io/buy-credits, then retry.',
  FORBIDDEN:
    "Request forbidden — if this API key has IP restrictions, your machine's IP may be blocked; check the key's settings in the Bouncify dashboard or use an unrestricted key.",
  RATE: 'Rate limit exceeded (documented 120 req/min) — pause before retrying; avoid tight polling loops, polling spends the same key budget.',
  TIMEOUT:
    'Verification did not complete upstream (success:false — typically a validation timeout). Do not treat this as a verdict. Server-side timeouts are refunded; a client that abandons the request is not.',
  NOT_SUCCESS: 'Upstream reported success:false — review the error message and retry if appropriate.',
  BAD_REQUEST: 'Fix the request and retry.',
  UPSTREAM: 'Retry shortly.',
  UNREACHABLE: 'Retry shortly; if it persists check https://bouncify.io.',
  INVALID_RESPONSE: 'Retry shortly; if it persists check https://bouncify.io status.',
};

function validateBaseUrl(rawUrl: string, allowInsecureHttp: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid BOUNCIFY_API_BASE_URL');
  }
  if (parsed.username || parsed.password) {
    throw new Error('BOUNCIFY_API_BASE_URL must not contain credentials');
  }
  if (parsed.protocol !== 'https:' && !(allowInsecureHttp && parsed.protocol === 'http:')) {
    throw new Error('BOUNCIFY_API_BASE_URL must use https://');
  }
  return parsed.toString().replace(/\/+$/, '');
}

function redactKey(text: string, apiKey?: string): string {
  let out = String(text).replace(/[\r\n]+/g, ' ').trim();
  if (apiKey && out.includes(apiKey)) {
    out = out.split(apiKey).join('[redacted]');
  }
  return out.length > 300 ? `${out.slice(0, 297)}...` : out;
}

function extractUpstreamMessage(payload: unknown, fallback: string, apiKey?: string): string {
  const p = payload as { result?: unknown; message?: unknown; error?: { message?: unknown } } | null;
  const raw = p?.result ?? p?.message ?? p?.error?.message;
  if (typeof raw === 'string' && raw.trim()) {
    return redactKey(raw, apiKey);
  }
  return fallback;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface BouncifyClientOptions {
  baseUrl?: string;
  fetchImpl?: FetchLike;
  verifyTimeoutMs?: number;
  allowInsecureHttp?: boolean;
}

export class BouncifyClient {
  readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly verifyTimeoutMs: number;

  constructor(opts: BouncifyClientOptions = {}) {
    this.baseUrl = validateBaseUrl(
      opts.baseUrl ?? process.env.BOUNCIFY_API_BASE_URL ?? DEFAULT_BASE_URL,
      opts.allowInsecureHttp ?? process.env.BOUNCIFY_ALLOW_INSECURE_HTTP === '1',
    );
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.verifyTimeoutMs = opts.verifyTimeoutMs ?? VERIFY_TIMEOUT_MS;
  }

  async #call(
    path: string,
    { method = 'GET', apiKey, signal }: { method?: string; apiKey: string; signal?: AbortSignal } = { apiKey: '' },
  ): Promise<unknown> {
    const url = `${this.baseUrl}${path}${path.includes('?') ? '&' : '?'}apikey=${encodeURIComponent(apiKey)}`;
    const headers: Record<string, string> = { 'user-agent': USER_AGENT };
    const timeoutSignal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers,
        signal: combinedSignal,
        redirect: 'error',
      });
    } catch {
      if (signal?.aborted) {
        throw new UpstreamError(499, 'CLIENT_ABORTED', 'Request aborted by client.', 'Retry if needed.');
      }
      // Network/timeout failure — never include URL or raw error (key redaction rule).
      throw new UpstreamError(503, 'UPSTREAM_UNREACHABLE', 'Bouncify API is unreachable or timed out.', GUIDANCE.UNREACHABLE);
    }

    let payload: unknown = null;
    try {
      payload = await res.json();
    } catch {
      /* non-JSON body — handled below */
    }

    if (res.status === 401) throw new UpstreamError(401, 'AUTH', extractUpstreamMessage(payload, 'Invalid API key.', apiKey), AUTH_CTA);
    if (res.status === 402) throw new UpstreamError(402, 'CREDITS', extractUpstreamMessage(payload, 'Insufficient credits.', apiKey), GUIDANCE.CREDITS);
    if (res.status === 403) throw new UpstreamError(403, 'FORBIDDEN', extractUpstreamMessage(payload, 'Access forbidden.', apiKey), GUIDANCE.FORBIDDEN);
    if (res.status === 429) throw new UpstreamError(429, 'RATE', extractUpstreamMessage(payload, 'Rate limit exceeded.', apiKey), GUIDANCE.RATE);
    if (res.status === 400) throw new UpstreamError(400, 'BAD_REQUEST', extractUpstreamMessage(payload, 'Invalid request.', apiKey), GUIDANCE.BAD_REQUEST);
    if (res.status >= 500) throw new UpstreamError(res.status, 'UPSTREAM', 'Bouncify API error.', GUIDANCE.UPSTREAM);
    // POST /v1/bulk returns HTTP 201 Created (FeathersJS express.rest); GET endpoints return 200.
    if (res.status !== 200 && res.status !== 201) {
      throw new UpstreamError(res.status, 'UNEXPECTED', 'Unexpected API response.', 'Retry; if persistent, report at https://bouncify.io.');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new UpstreamError(502, 'INVALID_RESPONSE', 'Unexpected non-JSON response from Bouncify API.', GUIDANCE.INVALID_RESPONSE);
    }

    // HTTP 200 is NOT success: timeout & auto_verify credit_error ship as 200 + success:false (FEA-017 §3.4).
    const p = payload as { success?: unknown; result?: unknown; message?: unknown; credit_error?: unknown };
    if (p.success === false) {
      const reason = redactKey(
        String(p.credit_error ?? p.result ?? p.message ?? 'Upstream reported success:false.'),
        apiKey,
      );
      let guidance = GUIDANCE.NOT_SUCCESS;
      if (p.result === 'Validation timedout') guidance = GUIDANCE.TIMEOUT;
      else if (p.credit_error || /credit/i.test(reason)) guidance = GUIDANCE.CREDITS;
      throw new UpstreamError(200, 'NOT_SUCCESS', reason, guidance);
    }
    return payload;
  }

  verifyEmail(apiKey: string, email: string, opts: { signal?: AbortSignal } = {}): Promise<unknown> {
    return this.#call(`/v1/verify?email=${encodeURIComponent(email)}&timeout=${this.verifyTimeoutMs}`, {
      apiKey,
      signal: opts.signal,
    });
  }

  jobStatus(apiKey: string, jobId: string, opts: { signal?: AbortSignal } = {}): Promise<unknown> {
    return this.#call(`/v1/bulk/${encodeURIComponent(jobId)}`, { apiKey, signal: opts.signal });
  }

  info(apiKey: string, opts: { signal?: AbortSignal } = {}): Promise<unknown> {
    return this.#call('/v1/info', { apiKey, signal: opts.signal });
  }
}
