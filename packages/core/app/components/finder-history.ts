/**
 * Where the finder keeps each person's Recent, apart from the finder so that
 * signing out can forget it without loading the finder.
 */
import { Effect } from "effect";

/** One key per user, so the next person on the browser never sees it. */
export const RECENT_PREFIX = "openworkspace-finder-recent:";

/** Forgets every Recent kept on this browser: signing out leaves nothing behind. */
export const forgetFinderHistory = Effect.sync(() => {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(RECENT_PREFIX)) localStorage.removeItem(key);
    }

    // What this browser kept before Recent was per person.
    localStorage.removeItem("openworkspace-finder-recent");
  } catch {
    // Storage blocked: nothing was kept.
  }
});
