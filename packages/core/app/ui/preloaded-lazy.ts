import { Component } from "effect/ui";

const lazies = new Set<Component.Lazy.Any>();

/**
 * A `Component.lazy` whose code the signed-in app loads before it first
 * shows (`preloadLazies`): its own chunk, yet opening it never shows a
 * placeholder that the screen then pushes aside. For screens, sections and
 * panels; something heavy that few people open (a PDF viewer) stays a plain
 * `Component.lazy`.
 */
export const preloadedLazy: typeof Component.lazy = (name, load) => {
  const lazy = Component.lazy(name, load);
  lazies.add(lazy);

  return lazy;
};

/**
 * Loads every `preloadedLazy`, and then those the loaded chunks declare,
 * until none is left. Settles when all did, loaded or failed: a chunk that
 * failed shows its fallback when opened.
 */
export const preloadLazies = () => preloadFrom(new Set());

function preloadFrom(started: Set<Component.Lazy.Any>): Promise<void> {
  const pending = [...lazies].filter((lazy) => !started.has(lazy));

  if (pending.length === 0) return Promise.resolve();

  for (const lazy of pending) started.add(lazy);

  return Promise.all(pending.map((lazy) => lazy.preload())).then(() =>
    preloadFrom(started)
  );
}
