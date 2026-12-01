import { createHash, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { reserveSentimentCall } from '@/lib/sentiment-budget';
import { validateContent } from '@/lib/utils';

export const dynamic = 'force-dynamic';

const opensAt = Date.parse('2026-11-30T23:00:00Z');
const classClosesAt = Date.parse('2026-12-01T23:00:00Z');
const makeupClosesAt = Date.parse('2026-12-06T23:00:00Z');
const maxBodyBytes = 4096;
const sentiments = {
  Positive: 'Expresses happiness, appreciation, satisfaction, or enthusiasm.',
  Negative: 'Expresses unhappiness, dissatisfaction, sadness, or frustration.',
  Neutral: 'Mainly factual or informative, with no strong positive or negative tone.',
  Chaotic: 'Playful chaos, exaggerated deadline panic, or a deliberately frantic tone.',
};

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function reply(body: unknown, status = 200, retryAfter?: string) {
  const headers = new Headers({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Class-Code',
    'Cache-Control': 'private, no-store',
  });
  if (retryAfter) headers.set('Retry-After', retryAfter);
  return NextResponse.json(body, { status, headers });
}

export async function OPTIONS() {
  const headers = reply(null).headers;
  return new NextResponse(null, { status: 204, headers });
}

export async function POST(request: NextRequest) {
  if (process.env.SENTIMENT_ENABLED !== 'true') {
    return reply({ error: 'The class sentiment demo is not enabled.' }, 503);
  }
  if (Date.now() < opensAt || Date.now() >= makeupClosesAt) {
    return reply({ error: 'Sentiment access is available 1–6 December 2026, Europe/Stockholm time, with the appropriate code.' }, 403);
  }
  const key = process.env.TYPESAFE_API_KEY;
  const classCode = process.env.SENTIMENT_CLASS_CODE;
  if (!key || !classCode || !(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID)) {
    return reply({ error: 'The class sentiment demo is not configured.' }, 503);
  }
  const supplied = request.headers.get('X-Class-Code') ?? '';
  const hash = (value: string) => createHash('sha256').update(value).digest();
  const access = [
    { code: classCode, closesAt: classClosesAt },
    { code: process.env.SENTIMENT_MAKEUP_CODE, closesAt: makeupClosesAt },
  ].find(({ code }) => code && timingSafeEqual(hash(supplied), hash(code)));
  if (!access) {
    return reply({ error: 'Enter the class or make-up code provided by your teacher.' }, 401);
  }
  if (Date.now() >= access.closesAt) {
    return reply({ error: 'This access code has expired. Ask your teacher on Slack about the make-up assignment.' }, 403);
  }
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return reply({ error: 'Send Content-Type application/json.' }, 415);
  }

  let body: unknown;
  const reader = request.body?.getReader();
  if (!reader) return reply({ error: 'Send a JSON body containing content.' }, 400);
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBodyBytes) {
        await reader.cancel();
        return reply({ error: 'Request body must be at most 4096 bytes.' }, 413);
      }
      chunks.push(value);
    }
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    return reply({ error: 'Invalid JSON in request body.' }, 400);
  } finally {
    reader.releaseLock();
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).length !== 1 || !Object.hasOwn(body, 'content')) {
    return reply({ error: 'Send only the content field.' }, 400);
  }
  const content = (body as { content: unknown }).content;
  const validation = validateContent(content);
  if (!validation.valid) return reply({ error: validation.error, field: 'content' }, 400);

  const reservation = await reserveSentimentCall();
  if (reservation === 'exhausted') {
    return reply({ error: 'The class demo has reached its shared usage limit.' }, 429);
  }
  if (reservation === 'busy') {
    return reply({ error: 'Another request is being counted. Try again shortly.' }, 429, '1');
  }
  if (reservation !== 'reserved') {
    return reply({ error: 'The class usage counter is unavailable. Try again later.' }, 503);
  }
  if (Date.now() >= access.closesAt) {
    return reply({ error: 'This sentiment access code has expired.' }, 403);
  }

  const startedAt = Date.now();
  let upstreamStatus: number | undefined;
  let upstreamRequestId: string | undefined;
  let stage: 'request' | 'response_json' = 'request';
  const sensitiveValues = [key, classCode, process.env.SENTIMENT_MAKEUP_CODE, validation.value]
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
  const safe = (value: unknown) => {
    if (typeof value !== 'string') return undefined;
    let text = value;
    for (const secret of sensitiveValues) {
      text = text.replaceAll(secret, '[redacted]')
        .replaceAll(JSON.stringify(secret).slice(1, -1), '[redacted]');
    }
    return text.replace(/Bearer\s+\S+|\b(?:vck_|sk-)[A-Za-z0-9_-]+/gi, '[redacted]').slice(0, 500);
  };
  const log = (level: 'info' | 'error', event: string, details: Record<string, unknown> = {}) => {
    console[level](JSON.stringify({
      event, model: 'typesafe-ai/jev-1.14.0', upstreamStatus, upstreamRequestId,
      durationMs: Date.now() - startedAt, ...details,
    }));
  };

  try {
    const response = await fetch('https://ai-gateway.vercel.sh/typesafe/v1/systemone', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'typesafe-ai/jev-1.14.0',
        state: validation.value,
        questions: {
          sentiment: {
            type: 'choice',
            instructions: 'Classify the overall sentiment of this short social post.',
            criteria: sentiments,
          },
        },
      }),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    upstreamStatus = response.status;
    upstreamRequestId = safe(response.headers.get('x-request-id') ?? response.headers.get('x-vercel-id'));
    if (!response.ok) {
      const failure: unknown = await response.json().catch(() => null);
      const top = object(failure);
      const error = object(top.error);
      log('error', 'sentiment_gateway_http_error', {
        errorType: safe(error.type ?? top.error_type),
        errorCode: safe(error.code ?? top.code),
        message: safe(error.message ?? top.message),
      });
      return reply({ error: 'The sentiment service is unavailable. Try again later.' }, 502);
    }
    stage = 'response_json';
    const result = await response.json();
    const answer = result?.answers?.sentiment;
    if (answer?.type !== 'choice' || typeof answer.choice !== 'string'
        || !Object.hasOwn(sentiments, answer.choice)
        || typeof answer.confidence !== 'number' || !Number.isFinite(answer.confidence)
        || answer.confidence < 0 || answer.confidence > 1) {
      log('error', 'sentiment_gateway_invalid_answer', {
        hasAnswers: Boolean(result?.answers),
        hasSentiment: Boolean(answer),
        isChoice: answer?.type === 'choice',
        hasAllowedChoice: typeof answer?.choice === 'string' && Object.hasOwn(sentiments, answer.choice),
        hasValidConfidence: typeof answer?.confidence === 'number' && Number.isFinite(answer.confidence)
          && answer.confidence >= 0 && answer.confidence <= 1,
      });
      return reply({ error: 'The sentiment service returned an invalid result.' }, 502);
    }
    log('info', 'sentiment_gateway_success', {
      generationId: safe(result?.provider_metadata?.gateway?.generationId),
    });
    return reply({ sentiment: answer.choice, confidence: answer.confidence });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    log('error', 'sentiment_gateway_exception', {
      stage,
      failureKind: timedOut ? 'timeout' : stage === 'response_json' && error instanceof SyntaxError ? 'invalid_json' : 'network',
    });
    return reply({ error: 'The sentiment service is unavailable. Try again later.' }, 502);
  }
}
