/** Error thrown for any failed translation request. */
export class TranslationError extends Error
{
    readonly status?: number;

    constructor(message: string, options?: { status?: number; cause?: unknown })
    {
        super(message);
        this.name = "TranslationError";
        this.status = options?.status;
        if (options?.cause !== undefined) {
            (this as { cause?: unknown }).cause = options.cause;
        }
    }
}

export interface RequestOptions
{
    timeout: number;
    retries: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const isRetryable = (status: number) => status === 429 || status >= 500;

/**
 * fetch() with a per-attempt timeout and exponential backoff (+ jitter) on
 * network errors, 429 and 5xx responses.
 */
export async function fetchWithRetry(
    url: string,
    init: RequestInit,
    { timeout, retries }: RequestOptions,
): Promise<Response>
{
    let lastError: unknown;
    let retryAfterMs = 0;

    for (let attempt = 0; attempt <= retries; attempt++) {
        if (attempt > 0) {
            const backoff = Math.min(500 * 2 ** (attempt - 1), 8000) + Math.random() * 250;
            await sleep(Math.max(backoff, Math.min(retryAfterMs, 30_000)));
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeout);
        try {
            const res = await fetch(url, { ...init, signal: controller.signal });
            if (res.ok) return res;

            lastError = new TranslationError(
                `Translation request failed with HTTP ${res.status}`,
                { status: res.status },
            );
            const retryAfter = Number(res.headers.get("retry-after"));
            retryAfterMs = Number.isFinite(retryAfter) ? retryAfter * 1000 : 0;
            // Drain the body so the connection can be reused.
            await res.arrayBuffer().catch(() => undefined);
            if (!isRetryable(res.status)) break;
        } catch (err) {
            lastError = new TranslationError(
                controller.signal.aborted
                    ? `Translation request timed out after ${timeout}ms`
                    : `Translation request failed: ${(err as Error)?.message ?? err}`,
                { cause: err },
            );
        } finally {
            clearTimeout(timer);
        }
    }

    throw lastError;
}
