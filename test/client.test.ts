import { describe, it, expect } from 'vitest';
import { BouncifyClient, UpstreamError, AUTH_CTA } from '../src/client.js';

function jsonResponse(status: number, body: unknown, ok = status >= 200 && status < 300) {
  return async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }) as unknown as Response;
}

const base = { baseUrl: 'https://api.bouncify.io.test', fetchImpl: jsonResponse(200, {}) } as const;

describe('BouncifyClient.verifyEmail wire discipline', () => {
  it('happy path returns the wire fixture', async () => {
    const fixture = { email: 'test@example.com', result: 'deliverable', message: 'OK', success: true, disposable: false, role: false, free_email: true, accept_all: false, spamtrap: false, domain: 'example.com' };
    const client = new BouncifyClient({ ...base, fetchImpl: jsonResponse(200, fixture) });
    const r = (await client.verifyEmail('KEY', 'test@example.com')) as typeof fixture;
    expect(r.result).toBe('deliverable');
    expect(r.success).toBe(true);
  });

  it('maps 401 to AUTH with the CR-mandated CTA guidance', async () => {
    const client = new BouncifyClient({ ...base, fetchImpl: jsonResponse(401, { result: 'Invalid API key', success: false }) });
    await expect(client.verifyEmail('BAD', 'a@b.com')).rejects.toMatchObject({ code: 'AUTH', guidance: AUTH_CTA });
  });

  it('maps 402/403/429/400/5xx to actionable codes', async () => {
    const cases: [number, string][] = [[402, 'CREDITS'], [403, 'FORBIDDEN'], [429, 'RATE'], [400, 'BAD_REQUEST'], [503, 'UPSTREAM']];
    for (const [status, code] of cases) {
      const client = new BouncifyClient({ ...base, fetchImpl: jsonResponse(status, { message: 'x' }) });
      await expect(client.verifyEmail('KEY', 'a@b.com')).rejects.toMatchObject({ code });
    }
  });

  it('non-JSON body → INVALID_RESPONSE', async () => {
    const client = new BouncifyClient({ ...base, fetchImpl: async () => new Response('<html>', { status: 200 }) as unknown as Response });
    await expect(client.verifyEmail('KEY', 'a@b.com')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('network failure → UPSTREAM_UNREACHABLE without URL leakage', async () => {
    const client = new BouncifyClient({ ...base, fetchImpl: async () => { throw new Error('ECONNREFUSED https://secret.example'); } });
    await expect(client.verifyEmail('KEY', 'a@b.com')).rejects.toSatisfy((e: UpstreamError) => {
      expect(e.code).toBe('UPSTREAM_UNREACHABLE');
      expect(e.message).not.toContain('secret.example');
      expect(e.message).not.toContain('KEY');
      return true;
    });
  });

  it('success:false shipped as HTTP 200 → NOT_SUCCESS, never a verdict', async () => {
    const client = new BouncifyClient({ ...base, fetchImpl: jsonResponse(200, { result: 'Validation timedout', success: false }) });
    await expect(client.verifyEmail('KEY', 'a@b.com')).rejects.toMatchObject({ code: 'NOT_SUCCESS', guidance: expect.stringContaining('Do not treat this as a verdict') });
  });

  it('credit_error in 200+success:false maps to CREDITS guidance', async () => {
    const client = new BouncifyClient({ ...base, fetchImpl: jsonResponse(200, { credit_error: 'insufficient credits', success: false }) });
    await expect(client.verifyEmail('KEY', 'a@b.com')).rejects.toMatchObject({ code: 'NOT_SUCCESS', guidance: expect.stringContaining('buy-credits') });
  });

  it('redacts the apikey from upstream messages', async () => {
    const client = new BouncifyClient({ ...base, fetchImpl: jsonResponse(400, { message: 'bad key SECRETKEYVALUE used' }) });
    await expect(client.verifyEmail('SECRETKEYVALUE', 'a@b.com')).rejects.toSatisfy((e: UpstreamError) => {
      expect(e.message.includes('SECRETKEYVALUE')).toBe(false);
      expect(e.message.includes('[redacted]')).toBe(true);
      return true;
    });
  });
});

describe('BouncifyClient.jobStatus + info', () => {
  it('jobStatus hits /v1/bulk/{id}', async () => {
    let capturedUrl = '';
    const client = new BouncifyClient({ baseUrl: 'https://api.bouncify.io.test', fetchImpl: async (url) => { capturedUrl = String(url); return jsonResponse(200, { job_id: 'j1', status: 'completed' })(); } });
    const r = (await client.jobStatus('KEY', 'j1')) as Record<string, unknown>;
    expect(r.status).toBe('completed');
    expect(capturedUrl).toContain('/v1/bulk/j1?apikey=KEY');
  });

  it('info returns the /v1/info payload', async () => {
    const client = new BouncifyClient({ ...base, fetchImpl: jsonResponse(200, { credits_info: { credits_remaining: 99 } }) });
    const r = (await client.info('KEY')) as { credits_info: { credits_remaining: number } };
    expect(r.credits_info.credits_remaining).toBe(99);
  });
});
