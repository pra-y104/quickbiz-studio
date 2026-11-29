/**
 * Media adapter selection.
 *
 * Builds the media provider registry from configuration. An adapter is
 * registered only when it is *configured*, and "configured" always means two
 * things: a usable credential is present **and** the deployment has explicitly
 * set `AI_MEDIA_ENABLED=true`. A key on its own can never start billable media
 * traffic. This is independent of `AI_ENABLED`, which governs text tools only.
 *
 * No adapter performs a network call at registration time.
 */

import type { Bindings } from '../../../config/env';
import { AiMediaProviderRegistry, type ReadonlyAiMediaRegistry } from '../registry';
import type { AiMediaProvider } from '../provider';
import type { AiMediaKind } from '../provider';
import { createOpenAICompatibleMediaAdapter } from './openai-compatible';

export interface MediaAdapterBuildResult {
  readonly registry: ReadonlyAiMediaRegistry;
}

function buildAdapters(bindings: Bindings): AiMediaProvider[] {
  const enabled = bindings.AI_MEDIA_ENABLED === 'true';
  const adapters: AiMediaProvider[] = [];

  const imageBase = bindings.AI_IMAGE_BASE_URL?.trim();
  if (imageBase) {
    const image = createOpenAICompatibleMediaAdapter({
      id: bindings.AI_IMAGE_PROVIDER_ID?.trim() || 'image-openai',
      label: 'OpenAI-compatible image provider',
      apiKey: bindings.AI_IMAGE_API_KEY?.trim() || null,
      enabled,
      baseUrl: imageBase,
      defaultModel: bindings.AI_IMAGE_MODEL?.trim() || 'gpt-image-1',
      kinds: ['image'],
    });
    if (image.isConfigured()) adapters.push(image);
  }

  const videoBase = bindings.AI_VIDEO_BASE_URL?.trim();
  if (videoBase) {
    const video = createOpenAICompatibleMediaAdapter({
      id: bindings.AI_VIDEO_PROVIDER_ID?.trim() || 'video-openai',
      label: 'OpenAI-compatible video provider',
      apiKey: bindings.AI_VIDEO_API_KEY?.trim() || null,
      enabled,
      baseUrl: videoBase,
      defaultModel: bindings.AI_VIDEO_MODEL?.trim() || 'video-01',
      kinds: ['video'],
    });
    if (video.isConfigured()) adapters.push(video);
  }

  return adapters;
}

export function buildMediaAdapterRegistry(bindings: Bindings): MediaAdapterBuildResult {
  const registry = new AiMediaProviderRegistry();
  for (const adapter of buildAdapters(bindings)) registry.register(adapter);

  return {
    registry: Object.freeze({
      get: (id: string) => registry.get(id),
      list: () => registry.list(),
      configured: () => registry.configured(),
      configuredFor: (kind: AiMediaKind) => registry.configuredFor(kind),
    }),
  };
}
