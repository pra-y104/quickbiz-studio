/**
 * OpenAI-compatible media adapter (image + video).
 *
 * Targets the widely-implemented `/images/generations` shape for images and a
 * generic binary-or-JSON endpoint for video, so a new provider is configuration,
 * not code. The application never depends on a single vendor.
 *
 * Safety posture mirrors the text adapters:
 *   * `isConfigured()` requires a key **and** the explicit media master switch;
 *   * the key travels in the `Authorization` header, never the URL;
 *   * provider text is normalised and errors are mapped, never echoed;
 *   * only real bytes cross the boundary — a missing/empty payload is an error,
 *     never a placeholder.
 */

import {
  AiMediaProviderError,
  type AiMediaGenerateRequest,
  type AiMediaGenerateResponse,
  type AiMediaKind,
  type AiMediaProvider,
} from '../provider';

export interface OpenAICompatibleMediaOptions {
  readonly id: string;
  readonly label: string;
  readonly apiKey: string | null;
  readonly enabled: boolean;
  /** Full base URL, e.g. `https://api.openai.com/v1`. */
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly kinds: readonly AiMediaKind[];
  /** Override for tests. */
  readonly fetchImpl?: typeof fetch;
}

interface ImageResponse {
  readonly data?: readonly { readonly b64_json?: string }[];
}

/** Decode a base64 payload (browser + Node) into bytes. */
function decodeBase64(value: string): Uint8Array {
  const binary =
    typeof atob === 'function' ? atob(value) : Buffer.from(value, 'base64').toString('binary');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Map an HTTP status to a provider error code without echoing the body. */
function mapHttpError(status: number): AiMediaProviderError {
  if (status === 429) {
    return new AiMediaProviderError('rate-limited', 'The provider rate limit was reached.', {
      retryAfterSeconds: 30,
    });
  }
  if (status === 401 || status === 403) {
    return new AiMediaProviderError('not-configured', 'The provider rejected the credential.');
  }
  if (status >= 500) {
    return new AiMediaProviderError('upstream', 'The provider reported a server error.');
  }
  return new AiMediaProviderError('upstream', 'The provider rejected the request.');
}

export function createOpenAICompatibleMediaAdapter(
  options: OpenAICompatibleMediaOptions,
): AiMediaProvider {
  const base = options.baseUrl.replace(/\/$/, '');
  const doFetch = options.fetchImpl ?? fetch;

  function isConfigured(): boolean {
    return options.enabled && typeof options.apiKey === 'string' && options.apiKey.length > 0;
  }

  async function generateImage(
    request: AiMediaGenerateRequest,
    model: string,
  ): Promise<AiMediaGenerateResponse> {
    let response: Response;
    try {
      response = await doFetch(`${base}/images/generations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${options.apiKey ?? ''}`,
        },
        body: JSON.stringify({
          model,
          prompt: request.prompt,
          n: 1,
          ...(request.width && request.height
            ? { size: `${request.width}x${request.height}` }
            : {}),
          response_format: 'b64_json',
        }),
        signal: request.signal,
      });
    } catch (error) {
      if (request.signal?.aborted) {
        throw new AiMediaProviderError('cancelled', 'The request was cancelled.', { cause: error });
      }
      throw new AiMediaProviderError('upstream', 'The request could not be sent.', {
        cause: error,
      });
    }

    const raw = await response.text();
    if (!response.ok) throw mapHttpError(response.status);

    let parsed: ImageResponse;
    try {
      parsed = raw.length > 0 ? (JSON.parse(raw) as ImageResponse) : {};
    } catch {
      throw new AiMediaProviderError('invalid-response', 'The provider returned a non-JSON body.');
    }

    const first = parsed.data?.[0];
    if (!first || typeof first.b64_json !== 'string' || first.b64_json.length === 0) {
      // A URL-only response would require a second fetch and redistribution
      // rights; this build accepts inline bytes only and fails closed otherwise.
      throw new AiMediaProviderError(
        'invalid-response',
        'The provider returned no inline image bytes.',
      );
    }

    return {
      kind: 'image',
      providerId: options.id,
      model,
      bytes: decodeBase64(first.b64_json),
      mimeType: 'image/png',
      width: request.width ?? null,
      height: request.height ?? null,
      durationSeconds: null,
    };
  }

  async function generateVideo(
    request: AiMediaGenerateRequest,
    model: string,
  ): Promise<AiMediaGenerateResponse> {
    let response: Response;
    try {
      response = await doFetch(`${base}/videos/generations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${options.apiKey ?? ''}`,
        },
        body: JSON.stringify({
          model,
          prompt: request.prompt,
          ...(request.durationSeconds ? { duration: request.durationSeconds } : {}),
        }),
        signal: request.signal,
      });
    } catch (error) {
      if (request.signal?.aborted) {
        throw new AiMediaProviderError('cancelled', 'The request was cancelled.', { cause: error });
      }
      throw new AiMediaProviderError('upstream', 'The request could not be sent.', {
        cause: error,
      });
    }

    if (!response.ok) throw mapHttpError(response.status);

    const contentType = response.headers.get('content-type') ?? 'application/octet-stream';

    // Binary response: the provider streamed the media directly.
    if (!contentType.includes('application/json')) {
      const buffer = new Uint8Array(await response.arrayBuffer());
      if (buffer.length === 0) {
        throw new AiMediaProviderError('invalid-response', 'The provider returned no video bytes.');
      }
      return {
        kind: 'video',
        providerId: options.id,
        model,
        bytes: buffer,
        mimeType: contentType,
        width: null,
        height: null,
        durationSeconds: request.durationSeconds ?? null,
      };
    }

    // JSON response carrying base64 bytes.
    const raw = await response.text();
    let parsed: { readonly b64_json?: string; readonly data?: { readonly b64_json?: string } };
    try {
      parsed = raw.length > 0 ? JSON.parse(raw) : {};
    } catch {
      throw new AiMediaProviderError('invalid-response', 'The provider returned a non-JSON body.');
    }
    const b64 = parsed.b64_json ?? parsed.data?.b64_json;
    if (typeof b64 !== 'string' || b64.length === 0) {
      throw new AiMediaProviderError('invalid-response', 'The provider returned no video bytes.');
    }
    return {
      kind: 'video',
      providerId: options.id,
      model,
      bytes: decodeBase64(b64),
      mimeType: 'video/webm',
      width: null,
      height: null,
      durationSeconds: request.durationSeconds ?? null,
    };
  }

  return {
    id: options.id,
    label: options.label,
    defaultModel: options.defaultModel,
    kinds: options.kinds,
    isConfigured,
    async generate(request: AiMediaGenerateRequest): Promise<AiMediaGenerateResponse> {
      if (!isConfigured()) {
        throw new AiMediaProviderError('not-configured', `${options.label} is not configured.`);
      }
      if (!options.kinds.includes(request.kind)) {
        throw new AiMediaProviderError(
          'not-configured',
          `${options.label} cannot generate ${request.kind}.`,
        );
      }
      const model = request.model ?? options.defaultModel;
      return request.kind === 'image'
        ? generateImage(request, model)
        : generateVideo(request, model);
    },
  };
}
