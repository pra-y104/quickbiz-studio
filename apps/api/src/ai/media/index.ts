/**
 * Production-facing AI media module surface.
 *
 * Provider-independent pieces only. The media master switch, credentials and
 * prices are read from the environment by the adapter builder; nothing here can
 * reach a network, a key or a paid API on import.
 */

export * from './provider';
export * from './registry';
export * from './execution';
export * from './pricing';
