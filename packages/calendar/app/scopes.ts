import type { Occurrence } from "../shared/api";
import type { EditScope } from "../shared/module";

/** What's done to an occurrence: a change, a removal, or an answer to an invitation. */
export type ScopeAction = "change" | "remove" | "answer";

/**
 * Which occurrences an action picked on `occurrence` can be for: none to
 * pick when it doesn't repeat. The person's own series takes any of them
 * (an answer is no action on it). Someone else's invitation is answered or
 * removed one occurrence or all of it, as when it ends is its organizer's,
 * and its own settings are the whole invitation's. The editor, the delete
 * dialog and the answer buttons all ask here.
 */
export function scopesFor(occurrence: Occurrence | null, action: ScopeAction) {
  const none: readonly EditScope[] = [];
  const any: readonly EditScope[] = ["this", "following", "all"];
  const oneOrAll: readonly EditScope[] = ["this", "all"];

  if (occurrence === null || occurrence.occurrence === null) return none;

  if (occurrence.answer === null) return action === "answer" ? none : any;

  return action === "change" ? none : oneOrAll;
}

/** A scope's choice, as the editor and the delete dialog name it. */
export const scopeLabels: Record<EditScope, string> = {
  this: "Only this event",
  following: "This and the events after it",
  all: "Every event in the series",
};

/** The scope choices of an action, for a select. */
export const scopeOptions = (
  occurrence: Occurrence | null,
  action: ScopeAction
) =>
  scopesFor(occurrence, action).map(
    (scope) => [scope, scopeLabels[scope]] as const
  );
