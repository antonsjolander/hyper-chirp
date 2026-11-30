import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BlobPreconditionFailedError, get, put } from '@vercel/blob';
import { reserveSentimentCall, SENTIMENT_BUDGET_PATH } from './sentiment-budget';

vi.mock('@vercel/blob', () => ({
  get: vi.fn(),
  put: vi.fn(),
  BlobPreconditionFailedError: class BlobPreconditionFailedError extends Error {},
}));

function file(remainingRequests: unknown, etag = 'version-1') {
  return {
    statusCode: 200 as const,
    stream: new Response(JSON.stringify({ remainingRequests })).body!,
    blob: {
      etag, url: 'https://test.private.blob.vercel-storage.com/budget.json',
      downloadUrl: 'https://test.private.blob.vercel-storage.com/budget.json',
      pathname: SENTIMENT_BUDGET_PATH, contentDisposition: '', cacheControl: 'private',
      uploadedAt: new Date(), contentType: 'application/json', size: 32,
    },
    headers: new Headers(),
  } as Awaited<ReturnType<typeof get>>;
}

describe('sentiment budget', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('reserves one call with an uncached read and conditional write', async () => {
    vi.mocked(get).mockResolvedValue(file(1000));
    vi.mocked(put).mockResolvedValue({} as Awaited<ReturnType<typeof put>>);
    expect(await reserveSentimentCall()).toBe('reserved');
    expect(get).toHaveBeenCalledWith(SENTIMENT_BUDGET_PATH, expect.objectContaining({ access: 'private', useCache: false }));
    expect(put).toHaveBeenCalledWith(SENTIMENT_BUDGET_PATH, '{"remainingRequests":999}', expect.objectContaining({ ifMatch: 'version-1' }));
  });

  it('lets only one concurrent request reserve the last slot', async () => {
    let version = 'version-1';
    vi.mocked(get).mockImplementation(async () => file(1));
    vi.mocked(put).mockImplementation(async (_path, _body, options) => {
      if (options.ifMatch !== version) throw new BlobPreconditionFailedError();
      version = 'version-2';
      return {} as Awaited<ReturnType<typeof put>>;
    });
    const results = await Promise.all([reserveSentimentCall(), reserveSentimentCall()]);
    expect(results.sort()).toEqual(['busy', 'reserved']);
  });

  it('does not write an exhausted budget', async () => {
    vi.mocked(get).mockResolvedValue(file(0));
    expect(await reserveSentimentCall()).toBe('exhausted');
    expect(put).not.toHaveBeenCalled();
  });

  it.each([-1, 1001, 1.5, '1000', null])('rejects invalid remaining count %s', async remaining => {
    vi.mocked(get).mockResolvedValue(file(remaining));
    expect(await reserveSentimentCall()).toBe('unavailable');
    expect(put).not.toHaveBeenCalled();
  });

  it('fails closed on missing file, missing ETag, read failure and write failure', async () => {
    vi.mocked(get).mockResolvedValueOnce(null).mockResolvedValueOnce(file(1, ''));
    expect(await reserveSentimentCall()).toBe('unavailable');
    expect(await reserveSentimentCall()).toBe('unavailable');
    vi.mocked(get).mockRejectedValueOnce(new Error('Read failed'));
    expect(await reserveSentimentCall()).toBe('unavailable');
    vi.mocked(get).mockResolvedValueOnce(file(1));
    vi.mocked(put).mockRejectedValueOnce(new Error('Write failed'));
    expect(await reserveSentimentCall()).toBe('unavailable');
  });
});
