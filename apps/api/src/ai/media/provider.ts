/**
 * Provider-independent AI media contract (image + video generation).
 *
 * Deliberately separate from the text `AiProvider` contract: media has a
 * different input (prompt, optional size/duration), a different output (binary
 * bytes, not JSON text), different abuse cases and a different cost profile, so
 * it must not share the text call path. The text tool catalogue and its eight
 * `ai` tools are untouched by this module.
 *
 * Rules an adapter must honour:
 *
 * 1. `generate` must reject with `AiMediaProviderError`. The message is for
 *    server logs only: the pipeline discards it and returns a fixed message
 *    chosen by `code`, so provider text can never reach a caller.
 * 2. `generate` must abort promptly when `request.signal` fires.
 * 3. `isConfigured()` is capability, not intent: true only when the adapter can
 *    actually reach its provider with a usable credential **and** the media
 *    master switch is on.
 * 4. Returned bytes must be the actual generated media; never a placeholder.
 */

/** The two media kinds this build knows about. */
export const AI_MEDIA_KINDS = ['image', 'video'] as const;
export type AiMediaKind = (typeof AI_MEDIA_KINDS)[number];

/** Stable, provider-independent failure vocabulary (mirrors the text codes). */
export const AI_MEDIA_ERROR_CODES = [
  'not-configured',
  'timeout',
  'cancelled',
  'rate-limited',
  'blocked',
  'invalid-response',
  'upstream',
] as const;
export type AiMediaProviderErrorCode = (typeof AI_MEDIA_ERROR_CODES)[number];

export interface AiMediaGenerateRequest {
  readonly kind: AiMediaKind;
  readonly prompt: string;
  /** Output width in pixels (image only; ignored for video). */
  readonly width?: number;
  /** Output height in pixels (image only; ignored for video). */
  readonly height?: number;
  /** Output duration in seconds (video only; ignored for image). */
  readonly durationSeconds?: number;
  /** Adapter default when omitted. */
  readonly model?: string;
  /** Cancellation from the caller and from the pipeline's timeout. */
  readonly signal?: AbortSignal;
}

/** Normalised media response. Provider metadata is dropped at the edge. */
export interface AiMediaGenerateResponse {
  readonly kind: AiMediaKind;
  readonly providerId: string;
  readonly model: string;
  /** Opaque bytes owned by the caller; never a URL. */
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly durationSeconds: number | null;
}

export interface AiMediaProvider {
  readonly id: string;
  readonly label: string;
  readonly defaultModel: string;
  /** Which kinds this adapter can produce. */
  readonly kinds: readonly AiMediaKind[];
  isConfigured(): boolean;
  generate(request: AiMediaGenerateRequest): Promise<AiMediaGenerateResponse>;
}

/**
 * The only error an adapter may throw across the boundary.
 *
 * `code` is a member of the shared `AI_MEDIA_ERROR_CODES` list so the interface
 * can switch on it without knowing the provider. `retryAfterSeconds` is advisory
 * and set only when the provider actually supplied one.
 */
export class AiMediaProviderError extends Error {
  readonly code: AiMediaProviderErrorCode;
  readonly retryAfterSeconds?: number;

  constructor(
    code: AiMediaProviderErrorCode,
    message: string,
    options: { readonly cause?: unknown; readonly retryAfterSeconds?: number } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AiMediaProviderError';
    this.code = code;
    if (options.retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = options.retryAfterSeconds;
    }
  }
}

export function isAiMediaProviderError(error: unknown): error is AiMediaProviderError {
  return error instanceof AiMediaProviderError;
}
