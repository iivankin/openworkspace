import type { IcsEvent } from "./ics.ts";
import type { EventRow, invitations } from "./schema.ts";

/** What of a message with a calendar file says where it stands. */
export type Message = Pick<
  typeof invitations.$inferSelect,
  | "method"
  | "recurrenceId"
  | "sequence"
  | "fromAddress"
  | "verified"
  | "applied"
  | "createdAt"
>;

const inOrder = (a: Message, b: Message) =>
  a.sequence - b.sequence || a.createdAt - b.createdAt;

/**
 * Where a message stands among the `others` its mailbox got for the event:
 * worked out in this one place, so the card and an answer always agree.
 * `mine` is the event on the person's calendar.
 *
 * What came after a message is of a higher SEQUENCE, or of the same and
 * later: a guest taken off and added back is asked again at the same one.
 */
export function standingOf(
  message: Message,
  event: Pick<IcsEvent, "organizer" | "status">,
  others: readonly Message[],
  mine: Pick<EventRow, "organizer" | "status" | "sequence"> | null
) {
  const { method, fromAddress, verified, recurrenceId } = message;

  // Whether an answer counted was settled when it came: the event may have
  // moved on since. One that didn't, though its sender is who it says, was
  // to an older version, or from someone not on the event.
  if (method === "REPLY") {
    if (message.applied) return "open";

    return verified ? "outdated" : "unverified";
  }

  const organizer = event.organizer?.address ?? null;

  if (
    method === "CANCEL" &&
    (!verified || fromAddress !== (mine ?? event).organizer?.address)
  ) {
    return "unverified";
  }

  // A cancellation counts from the organizer as DMARC vouches, also of the
  // whole event; one of another occurrence leaves this standing.
  const later = others
    .filter(
      (other) =>
        inOrder(other, message) > 0 &&
        (other.method === "REQUEST"
          ? other.recurrenceId === recurrenceId
          : other.method === "CANCEL" &&
            other.verified &&
            other.fromAddress === organizer &&
            [0, recurrenceId].includes(other.recurrenceId))
    )
    .sort(inOrder);

  const last = later.at(-1);

  if (method === "CANCEL") {
    return last?.method === "REQUEST" ? "outdated" : "cancelled";
  }

  if (
    event.status === "cancelled" ||
    last?.method === "CANCEL" ||
    (mine?.status === "cancelled" && mine.sequence >= message.sequence)
  ) {
    return "cancelled";
  }

  // The same version sent again replaces nothing, unless it was off between.
  return later.some(
    (other) => other.method === "CANCEL" || other.sequence > message.sequence
  )
    ? "outdated"
    : "open";
}
