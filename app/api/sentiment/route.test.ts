import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { reserveSentimentCall } from '@/lib/sentiment-budget';
import { OPTIONS, POST } from './route';

vi.mock('@/lib/sentiment-budget', () => ({ reserveSentimentCall: vi.fn() }));

const endpoint = 'http://localhost:3000/api/sentiment';
const apiKey = 'test-key-not-real';
const classCode = 'class-test';
const makeupCode = 'makeup-test';

function request(body: unknown = { content: 'I loved the workshop!' }, headers: Record<string, string> = {}) {
  return new NextRequest(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Class-Code': classCode, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function answer(choice = 'Positive', confidence: unknown = 0.9) {
  return { answers: { sentiment: { type: 'choice', choice, confidence } } };
}

describe('POST /api/sentiment', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    vi.stubEnv('SENTIMENT_ENABLED', 'true');
    vi.stubEnv('TYPESAFE_DIRECT_API_KEY', apiKey);
    vi.stubEnv('SENTIMENT_CLASS_CODE', classCode);
    vi.stubEnv('SENTIMENT_MAKEUP_CODE', makeupCode);
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'test-blob-token');
    vi.stubEnv('BLOB_STORE_ID', '');
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockResolvedValue(new Response(JSON.stringify(answer()), { status: 200 }));
    vi.mocked(reserveSentimentCall).mockResolvedValue('reserved');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns a slim validated answer and fixes the model and question on the server', async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ sentiment: 'Positive', confidence: 0.9 });
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.typesafe.ai/v1/systemone');
    expect(options.headers.Authorization).toBe(`Bearer ${apiKey}`);
    expect(options.redirect).toBe('error');
    expect(JSON.parse(options.body)).toEqual(expect.objectContaining({
      model: 'jev-1.14.0',
      state: 'I loved the workshop!',
      questions: { sentiment: expect.objectContaining({ type: 'choice', criteria: expect.objectContaining({ Positive: expect.any(String), Chaotic: expect.any(String) }) }) },
    }));
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(vi.mocked(reserveSentimentCall).mock.invocationCallOrder[0]).toBeLessThan(fetchMock.mock.invocationCallOrder[0]);
  });

  it.each(['2026-11-30T22:59:59Z', '2026-12-01T23:00:00Z'])('closes outside the class day at %s', async time => {
    vi.setSystemTime(new Date(time));
    expect((await POST(request())).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(reserveSentimentCall).not.toHaveBeenCalled();
  });

  it.each(['2026-11-30T23:00:00Z', '2026-12-02T10:00:00Z', '2026-12-06T22:59:59Z'])('accepts the make-up code during its own window at %s', async time => {
    vi.setSystemTime(new Date(time));
    const response = await POST(request(undefined, { 'X-Class-Code': makeupCode }));
    expect(response.status).toBe(200);
    expect(reserveSentimentCall).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['2026-11-30T22:59:59Z', '2026-12-06T23:00:00Z', '2026-12-07T10:00:00Z'])('rejects the make-up code outside its window at %s', async time => {
    vi.setSystemTime(new Date(time));
    expect((await POST(request(undefined, { 'X-Class-Code': makeupCode }))).status).toBe(403);
    expect(reserveSentimentCall).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not extend the class code when make-up access is open', async () => {
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));
    expect((await POST(request())).status).toBe(403);
    expect(reserveSentimentCall).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['', undefined])('keeps class access working without a make-up code (%s) and never accepts an empty code', async code => {
    vi.stubEnv('SENTIMENT_MAKEUP_CODE', code);
    expect((await POST(request())).status).toBe(200);
    vi.clearAllMocks();
    expect((await POST(request(undefined, { 'X-Class-Code': '' }))).status).toBe(401);
    expect(reserveSentimentCall).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a wrong code after class while make-up access is open', async () => {
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));
    expect((await POST(request(undefined, { 'X-Class-Code': 'wrong-code' }))).status).toBe(401);
    expect(reserveSentimentCall).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [classCode, '2026-12-01T23:00:00Z'],
    [makeupCode, '2026-12-06T23:00:00Z'],
  ])('rechecks the selected code expiry after reserving a call', async (code, expiresAt) => {
    vi.setSystemTime(new Date(Date.parse(expiresAt) - 1));
    vi.mocked(reserveSentimentCall).mockImplementationOnce(async () => {
      vi.setSystemTime(new Date(expiresAt));
      return 'reserved';
    });
    expect((await POST(request(undefined, { 'X-Class-Code': code }))).status).toBe(403);
    expect(reserveSentimentCall).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['SENTIMENT_ENABLED', 'TYPESAFE_DIRECT_API_KEY', 'SENTIMENT_CLASS_CODE', 'BLOB_READ_WRITE_TOKEN'])('fails closed when %s is missing', async name => {
    vi.stubEnv(name, '');
    expect((await POST(request())).status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(reserveSentimentCall).not.toHaveBeenCalled();
  });

  it('rejects a wrong class code before spending any budget', async () => {
    const response = await POST(request(undefined, { 'X-Class-Code': 'wrong-code' }));
    expect(response.status).toBe(401);
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain('X-Class-Code');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(reserveSentimentCall).not.toHaveBeenCalled();
  });

  it('does not fall back to the legacy Gateway key when the direct TypeSafe key is missing', async () => {
    vi.stubEnv('TYPESAFE_DIRECT_API_KEY', '');
    vi.stubEnv('TYPESAFE_API_KEY', 'legacy-gateway-key');
    expect((await POST(request())).status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(reserveSentimentCall).not.toHaveBeenCalled();
  });

  it.each([null, [], {}, { content: '   ' }, { content: 3 }, { content: 'x'.repeat(281) }, { content: 'Hi', model: 'other' }])('rejects invalid content or extra fields', async body => {
    expect((await POST(request(body))).status).toBe(400);
    expect(reserveSentimentCall).not.toHaveBeenCalled();
  });

  it('rejects malformed JSON, unsupported content type, and streamed oversize bodies', async () => {
    expect((await POST(request('{'))).status).toBe(400);
    expect((await POST(request({}, { 'Content-Type': 'text/plain' }))).status).toBe(415);
    const chunks = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"content":"'));
        controller.enqueue(new TextEncoder().encode('x'.repeat(4096)));
        controller.close();
      },
    });
    const streamed = new NextRequest(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Class-Code': classCode },
      body: chunks,
      duplex: 'half',
    } as NonNullable<ConstructorParameters<typeof NextRequest>[1]>);
    expect((await POST(streamed)).status).toBe(413);
    expect(reserveSentimentCall).not.toHaveBeenCalled();
  });

  it.each([['exhausted', 429], ['busy', 429], ['unavailable', 503]] as const)('does not call Jev when reservation is %s', async (reservation, status) => {
    vi.mocked(reserveSentimentCall).mockResolvedValue(reservation);
    const response = await POST(request());
    expect(response.status).toBe(status);
    if (reservation === 'busy') expect(response.headers.get('Retry-After')).toBe('1');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('allows only the reserved concurrent request to call the provider', async () => {
    vi.mocked(reserveSentimentCall).mockResolvedValueOnce('reserved').mockResolvedValueOnce('busy');
    const responses = await Promise.all([POST(request()), POST(request())]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 429]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the reservation consumed after a provider failure and hides provider details', async () => {
    fetchMock.mockResolvedValue(new Response(apiKey, { status: 500 }));
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain(apiKey);
    expect(reserveSentimentCall).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([answer('Unknown'), answer('Positive', -1), answer('Positive', 1.1), answer('Positive', '0.9'), {}, { answers: { sentiment: { type: 'score', choice: 'Positive', confidence: 1 } } }])('rejects malformed provider answers', async value => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(value)));
    expect((await POST(request())).status).toBe(502);
  });

  it('handles network failure without retries or leaking credentials', async () => {
    fetchMock.mockRejectedValue(new Error(apiKey));
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain(apiKey);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(vi.mocked(console.error).mock.calls[0][0]))).toEqual(expect.objectContaining({
      event: 'sentiment_typesafe_exception', stage: 'request', failureKind: 'network',
    }));
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(apiKey);
  });

  it('logs TypeSafe HTTP errors with status and request ID while redacting sensitive values', async () => {
    const content = 'Private student message';
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: {
      type: 'invalid_request_error', code: 'unknown_model',
      message: `Unknown model. ${apiKey} ${classCode} ${makeupCode} ${content} Bearer another-token vck_anothersecret sk-anothersecret`,
    } }), { status: 400, headers: { 'x-request-id': 'typesafe-request-123' } }));
    const response = await POST(request({ content }));
    expect(response.status).toBe(502);
    const logs = JSON.stringify(vi.mocked(console.error).mock.calls);
    const entry = JSON.parse(String(vi.mocked(console.error).mock.calls[0][0]));
    expect(entry).toEqual(expect.objectContaining({
      event: 'sentiment_typesafe_http_error', upstreamStatus: 400,
      upstreamRequestId: 'typesafe-request-123', errorType: 'invalid_request_error',
      errorCode: 'unknown_model', durationMs: expect.any(Number),
    }));
    expect(entry.message).toContain('Unknown model.');
    for (const secret of [apiKey, classCode, makeupCode, content, 'another-token', 'vck_anothersecret', 'sk-anothersecret']) {
      expect(logs).not.toContain(secret);
    }
    expect(await response.text()).not.toContain('unknown_model');
  });

  it('logs TypeSafe authentication errors and non-JSON upstream failures', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Authentication failed', error_type: 'authentication_error' }), { status: 401 }));
    expect((await POST(request())).status).toBe(502);
    expect(JSON.parse(String(vi.mocked(console.error).mock.calls[0][0]))).toEqual(expect.objectContaining({
      upstreamStatus: 401, errorType: 'authentication_error', message: 'Authentication failed',
    }));
    fetchMock.mockResolvedValueOnce(new Response('<html>Unavailable</html>', { status: 503 }));
    expect((await POST(request())).status).toBe(502);
    expect(JSON.parse(String(vi.mocked(console.error).mock.calls[1][0]))).toEqual(expect.objectContaining({
      event: 'sentiment_typesafe_http_error', upstreamStatus: 503,
    }));
  });

  it('distinguishes malformed success JSON from timeouts without logging exception messages', async () => {
    fetchMock.mockResolvedValueOnce(new Response('not json', { status: 200 }));
    expect((await POST(request())).status).toBe(502);
    expect(JSON.parse(String(vi.mocked(console.error).mock.calls[0][0]))).toEqual(expect.objectContaining({
      event: 'sentiment_typesafe_exception', upstreamStatus: 200, stage: 'response_json', failureKind: 'invalid_json',
    }));
    fetchMock.mockRejectedValueOnce(new DOMException(apiKey, 'TimeoutError'));
    expect((await POST(request())).status).toBe(502);
    expect(JSON.parse(String(vi.mocked(console.error).mock.calls[1][0]))).toEqual(expect.objectContaining({
      event: 'sentiment_typesafe_exception', stage: 'request', failureKind: 'timeout',
    }));
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(apiKey);
  });

  it('logs successful requests and invalid answer structure without content or raw answers', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(answer())));
    expect((await POST(request())).status).toBe(200);
    expect(JSON.parse(String(vi.mocked(console.info).mock.calls[0][0]))).toEqual(expect.objectContaining({
      event: 'sentiment_typesafe_success', provider: 'typesafe', model: 'jev-1.14.0', upstreamStatus: 200,
    }));
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(answer(apiKey))));
    expect((await POST(request())).status).toBe(502);
    expect(JSON.parse(String(vi.mocked(console.error).mock.calls[0][0]))).toEqual(expect.objectContaining({
      event: 'sentiment_typesafe_invalid_answer', hasAllowedChoice: false,
    }));
    const logs = JSON.stringify([...vi.mocked(console.info).mock.calls, ...vi.mocked(console.error).mock.calls]);
    expect(logs).not.toContain(apiKey);
    expect(logs).not.toContain('I loved the workshop!');
  });

  it('answers preflight without authentication or budget use', async () => {
    vi.stubEnv('TYPESAFE_DIRECT_API_KEY', '');
    const response = await OPTIONS();
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Methods')).toBe('POST, OPTIONS');
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain('X-Class-Code');
    expect(reserveSentimentCall).not.toHaveBeenCalled();
  });
});
