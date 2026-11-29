/**
 * AI media provider registry.
 *
 * The registry is an allow-list: a provider can only be used if an adapter was
 * compiled in **and** explicitly registered. Production registration is local to
 * the adapter builder; this module only exposes a frozen, read-only view, so no
 * other file can add an adapter to the running application.
 */

import type { AiAvailabilityReason } from '@quickbiz/shared';
import type { AiMediaKind, AiMediaProvider } from './provider';

/** The only operations the rest of the application may perform. */
export interface ReadonlyAiMediaRegistry {
  get(id: string): AiMediaProvider | undefined;
  list(): readonly AiMediaProvider[];
  configured(): readonly AiMediaProvider[];
  /** Configured providers that can produce `kind`. */
  configuredFor(kind: AiMediaKind): readonly AiMediaProvider[];
}

export class AiMediaProviderRegistry implements ReadonlyAiMediaRegistry {
  readonly #providers = new Map<string, AiMediaProvider>();

  register(provider: AiMediaProvider): void {
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(provider.id)) {
      throw new Error(`Invalid AI media provider id: ${provider.id}`);
    }
    if (this.#providers.has(provider.id)) {
      throw new Error(`AI media provider already registered: ${provider.id}`);
    }
    this.#providers.set(provider.id, provider);
  }

  get(id: string): AiMediaProvider | undefined {
    return this.#providers.get(id);
  }

  list(): readonly AiMediaProvider[] {
    return [...this.#providers.values()];
  }

  configured(): readonly AiMediaProvider[] {
    return this.list().filter((provider) => provider.isConfigured());
  }

  /** Providers that can produce `kind` and are configured. */
  configuredFor(kind: AiMediaKind): readonly AiMediaProvider[] {
    return this.configured().filter((provider) => provider.kinds.includes(kind));
  }
}

export interface AiMediaAvailability {
  readonly configured: boolean;
  readonly reason: AiAvailabilityReason;
  readonly providers: readonly { id: string; label: string; kinds: readonly AiMediaKind[] }[];
}

/**
 * Describe media availability from the registry, never from configuration.
 *
 * With no adapter registered the reason is `no-adapters-registered`; with an
 * adapter but no credential it is `provider-not-configured`; otherwise `ready`.
 */
export function describeMediaAvailability(registry: ReadonlyAiMediaRegistry): AiMediaAvailability {
  const list = registry.list();
  const providers = list.map((provider) => ({
    id: provider.id,
    label: provider.label,
    kinds: provider.kinds,
  }));

  if (list.length === 0) {
    return { configured: false, reason: 'no-adapters-registered', providers };
  }

  const ready = registry.configured().length > 0;
  return {
    configured: ready,
    reason: ready ? 'ready' : 'provider-not-configured',
    providers,
  };
}
