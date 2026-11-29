/**
 * Shared AI media execution pipeline.
 *
 * One code path runs every media request: validate the request, call a provider
 * with a hard timeout and cancellation, then confirm real bytes came back.
 * Nothing reaches a caller unless it satisfies the contract.
 *
 * Transport-agnostic: the HTTP route owns auth, billing and idempotency; this
 * module owns the provider call and its failure vocabulary.
 */

import {
  isAiMediaProviderError,
  type AiMediaGenerateResponse,
  type AiMediaProvider,
} from './provider';
import type { AiMediaProviderErrorCode } from './provider';

/** Per-run budget when a caller does not supply one. */
export const DEFAULT_MEDIA_TIMEOUT_MS = 60_000;
/** Hard ceiling for a caller-supplied budget, so no request can hang forever. */
export const MAX_MEDIA_TIMEOUT_MS = 180_000;

/** Fixed, caller-safe text per provider error code. */
const SAFE_PROVIDER_MESSAGES: Readonly<Record<AiMediaProviderErrorCode, string>> = {
  'not-configured': 'No AI media provider is configured.',
  timeout: 'The AI media provider did not answer in time.',
  cancelled: 'The AI media request was cancelled.',
  'rate-limited': 'The AI media provider asked us to slow down. Try again shortly.',
  blocked: 'The AI media provider blocked this request.',
  'invalid-response': 'The AI media provider returned a response that could not be used.',
  upstream: 'The AI media provider failed.',
};

export class AiMediaExecutionError extends Error {
  readonly reason: AiMediaProviderErrorCode;
  readonly retryAfterSeconds?: number;

  constructor(
    reason: AiMediaProviderErrorCode,
    message: string,
    options: { readonly retryAfterSeconds?: number } = {},
  ) {
    super(message);
    this.name = 'AiMediaExecutionError';
    this.reason = reason;
    if (options.retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = options.retryAfterSeconds;
    }
  }
}

export function toMediaExecutionError(error: unknown): AiMediaExecutionError {
  if (error instanceof AiMediaExecutionError) return error;
  if (isAiMediaProviderError(error)) {
    return new AiMediaExecutionError(error.code, SAFE_PROVIDER_MESSAGES[error.code], {
      ...(error.retryAfterSeconds === undefined
        ? {}
        : { retryAfterSeconds: error.retryAfterSeconds }),
    });
  }
  return new AiMediaExecutionError('upstream', SAFE_PROVIDER_MESSAGES.upstream);
}

function assertTimeout(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined) return DEFAULT_MEDIA_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_MEDIA_TIMEOUT_MS) {
    throw new RangeError(`timeoutMs must be between 1 and ${MAX_MEDIA_TIMEOUT_MS}`);
  }
  return Math.floor(timeoutMs);
}

export interface ExecuteMediaOptions {
  readonly provider: AiMediaProvider;
  readonly request: {
    readonly kind: 'image' | 'video';
    readonly prompt: string;
    readonly width?: number;
    readonly height?: number;
    readonly durationSeconds?: number;
  };
  readonly model?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

/**
 * Run a media generation with a single budget that aborts on caller cancellation
 * or timeout. An adapter that ignores the signal still cannot hang the request,
 * because the abort promise settles the pipeline anyway.
 */
export async function executeMediaGeneration(
  options: ExecuteMediaOptions,
): Promise<AiMediaGenerateResponse> {
  const { provider } = options;
  const timeoutMs = assertTimeout(options.timeoutMs);

  if (!provider.isConfigured()) {
    throw new AiMediaExecutionError('not-configured', 'No AI media provider is configured.');
  }

  const controller = new AbortController();
  let abortReason: 'timeout' | 'cancelled' | null = null;
  let rejectAbort: ((error: AiMediaExecutionError) => void) | undefined;

  const onAbort = (): void => {
    rejectAbort?.(
      new AiMediaExecutionError(
        abortReason === 'timeout' ? 'timeout' : 'cancelled',
        abortReason === 'timeout'
          ? SAFE_PROVIDER_MESSAGES.timeout
          : SAFE_PROVIDER_MESSAGES.cancelled,
      ),
    );
  };

  const abortFromCaller = (): void => {
    if (controller.signal.aborted) return;
    abortReason = 'cancelled';
    controller.abort();
  };

  if (options.signal?.aborted) {
    abortFromCaller();
  } else {
    options.signal?.addEventListener('abort', abortFromCaller, { once: true });
  }

  const abortPromise = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  controller.signal.addEventListener('abort', onAbort, { once: true });
  if (controller.signal.aborted) onAbort();

  let timer: ReturnType<typeof setTimeout> | undefined;
  if (!controller.signal.aborted) {
    timer = setTimeout(() => {
      if (controller.signal.aborted) return;
      abortReason = 'timeout';
      controller.abort();
    }, timeoutMs);
  }

  try {
    const response = await Promise.race([
      provider.generate({
        kind: options.request.kind,
        prompt: options.request.prompt,
        ...(options.request.width === undefined ? {} : { width: options.request.width }),
        ...(options.request.height === undefined ? {} : { height: options.request.height }),
        ...(options.request.durationSeconds === undefined
          ? {}
          : { durationSeconds: options.request.durationSeconds }),
        ...(options.model === undefined ? {} : { model: options.model }),
        signal: controller.signal,
      }),
      abortPromise,
    ]);

    if (!(response.bytes instanceof Uint8Array) || response.bytes.length === 0) {
      throw new AiMediaExecutionError(
        'invalid-response',
        'The AI media provider returned no usable bytes.',
      );
    }

    return response;
  } catch (error) {
    throw toMediaExecutionError(error);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    options.signal?.removeEventListener('abort', abortFromCaller);
    controller.signal.removeEventListener('abort', onAbort);
  }
}

export type AiMediaFailureKind = 'unavailable' | 'provider';

export interface AiMediaFailureDescription {
  readonly kind: AiMediaFailureKind;
  readonly reason: AiMediaProviderErrorCode;
  readonly retryAfterSeconds?: number;
}

/** Map a pipeline failure to a transport-level decision. */
export function describeMediaFailure(error: unknown): AiMediaFailureDescription | null {
  if (error instanceof AiMediaExecutionError) {
    return {
      kind: error.reason === 'not-configured' ? 'unavailable' : 'provider',
      reason: error.reason,
      ...(error.retryAfterSeconds === undefined
        ? {}
        : { retryAfterSeconds: error.retryAfterSeconds }),
    };
  }
  return null;
}
