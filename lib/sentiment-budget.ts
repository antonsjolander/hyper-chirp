import { BlobPreconditionFailedError, get, put } from '@vercel/blob';

export const SENTIMENT_BUDGET_PATH = 'sentiment/2026-12-01.json';
export const SENTIMENT_REQUEST_LIMIT = 1000;

export type Reservation = 'reserved' | 'exhausted' | 'busy' | 'unavailable';

export async function reserveSentimentCall(): Promise<Reservation> {
  try {
    const file = await get(SENTIMENT_BUDGET_PATH, {
      access: 'private',
      useCache: false,
      abortSignal: AbortSignal.timeout(5000),
    });
    if (file?.statusCode !== 200 || !file.blob.etag) return 'unavailable';
    const budget = await new Response(file.stream).json();
    const remaining = budget?.remainingRequests;
    if (!Number.isInteger(remaining) || remaining < 0 || remaining > SENTIMENT_REQUEST_LIMIT) {
      return 'unavailable';
    }
    if (remaining === 0) return 'exhausted';

    await put(SENTIMENT_BUDGET_PATH, JSON.stringify({ remainingRequests: remaining - 1 }), {
      access: 'private',
      contentType: 'application/json',
      ifMatch: file.blob.etag,
      abortSignal: AbortSignal.timeout(5000),
    });
    return 'reserved';
  } catch (error) {
    if (error instanceof BlobPreconditionFailedError) return 'busy';
    console.error('Sentiment budget is unavailable.');
    return 'unavailable';
  }
}
