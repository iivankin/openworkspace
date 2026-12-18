/**
 * A value kept in this isolate's memory for `ttlMs`. Reads in other isolates
 * (and writes made elsewhere) are seen only once the entry expires, so use it
 * only for inputs where that much staleness is acceptable. A failed load is
 * not kept.
 *
 * Only a loaded value is shared, never a load in progress: a promise belongs
 * to the request that started it, and one that request leaves unsettled (it
 * ended first) can never settle in another. Requests that miss at the same
 * time each load it.
 */
export function isolateCache<T>(
  ttlMs: number,
  load: (binding: D1Database) => Promise<T>
) {
  let entry: { value: T; expiresAt: number } | null = null;
  // Bumped by `clear`: a load that started before it isn't kept.
  let generation = 0;

  return {
    async get(binding: D1Database) {
      if (entry && entry.expiresAt > Date.now()) return entry.value;
      const started = generation;
      const value = await load(binding);

      if (started === generation) {
        entry = { value, expiresAt: Date.now() + ttlMs };
      }

      return value;
    },
    /** Drops the entry, e.g. after this isolate changed the underlying rows. */
    clear() {
      entry = null;
      generation += 1;
    },
  };
}

/** How long workspace-wide inputs to the reader's sender checks are reused. */
export const WORKSPACE_CACHE_TTL_MS = 60_000;
