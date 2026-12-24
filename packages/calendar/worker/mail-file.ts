import PostalMime from "postal-mime";

import { mainAndOverrides, MAX_ICS_BYTES, readCalendar } from "./ics.ts";
import { readReceivedMessage } from "./mail.ts";

/**
 * The calendar file a message carries. One with an iTIP method is an
 * invitation, an answer or a cancellation (inbound.ts, invitations.ts); any
 * other, as a ticket's or a booking's, is an appointment to add
 * (mail-events.ts).
 */

export const isCalendarPart = (part: {
  readonly contentType: string;
  readonly filename: string;
}) =>
  part.contentType.toLowerCase().startsWith("text/calendar") ||
  part.filename.toLowerCase().endsWith(".ics");

/** What a received message's calendar file says, and who sent it; null without a file that can be read. */
export async function calendarFile(
  env: Env,
  message: { readonly mailboxId: string; readonly messageId: string }
) {
  const raw = await readReceivedMessage(env, message);

  if (!raw) return null;

  const parsed = await PostalMime.parse(raw, {
    attachmentEncoding: "arraybuffer",
  });

  const part = parsed.attachments.find((attachment) =>
    isCalendarPart({
      contentType: attachment.mimeType,
      filename: attachment.filename ?? "",
    })
  );

  if (!part) return null;

  const text =
    part.content instanceof ArrayBuffer || ArrayBuffer.isView(part.content)
      ? new TextDecoder().decode(part.content)
      : part.content;

  const calendar = text.length > MAX_ICS_BYTES ? null : readCalendar(text);

  return (
    calendar && {
      text,
      method: calendar.method,
      ...mainAndOverrides(calendar.events),
      from: parsed.from?.address?.toLowerCase() ?? null,
    }
  );
}

const methods = ["REQUEST", "REPLY", "CANCEL"] as const;

/** The iTIP method a file has, of those the calendar takes. */
export const itipMethod = (method: string | null) =>
  methods.find((known) => known === method) ?? null;
