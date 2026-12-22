import { foldLine, mailtoAddress, parseIcs, parseTime } from "./ics.ts";
import type { IcsComponent } from "./ics.ts";

/**
 * Free-busy over CalDAV (RFC 6638 §5): an app POSTs a VFREEBUSY request to
 * the person's outbox when they add guests, and gets each guest's busy time
 * back, as the workspace knows it, without what the events are.
 */

/** At most this many guests in one request, and this long a range. */
export const MAX_FREEBUSY_ATTENDEES = 50;

const MAX_RANGE = 400 * 24 * 60 * 60 * 1000;

const first = (component: IcsComponent, name: string) =>
  component.properties.find((property) => property.name === name);

/** What a free-busy request asks: whose busy time, and when; null if it isn't one. */
export function freeBusyRequest(text: string) {
  const roots = parseIcs(text);
  const calendar = roots?.find((root) => root.name === "VCALENDAR");
  const query = calendar?.components.find((item) => item.name === "VFREEBUSY");

  if (!calendar || !query) return null;

  const method = first(calendar, "METHOD")?.value.trim().toUpperCase();
  const startProperty = first(query, "DTSTART");
  const endProperty = first(query, "DTEND");

  const start =
    startProperty && parseTime(startProperty.value, startProperty.params);

  const end = endProperty && parseTime(endProperty.value, endProperty.params);

  if (method !== "REQUEST" || !start || !end || end.ms <= start.ms) {
    return null;
  }

  const attendees = [
    ...new Set(
      query.properties.flatMap((property) => {
        const address =
          property.name === "ATTENDEE" ? mailtoAddress(property.value) : null;

        return address ? [address] : [];
      })
    ),
  ];

  const organizer = first(query, "ORGANIZER");

  return {
    uid: first(query, "UID")?.value.trim() ?? "",
    from: start.ms,
    to: Math.min(end.ms, start.ms + MAX_RANGE),
    organizer: organizer ? mailtoAddress(organizer.value) : null,
    attendees,
  };
}

export type FreeBusyRequest = NonNullable<ReturnType<typeof freeBusyRequest>>;

const utc = (ms: number) =>
  new Date(ms).toISOString().replaceAll(/[-:]/gu, "").replace(/\.\d+/u, "");

/** Busy blocks merged where they touch or overlap, inside the range, earliest first. */
export function mergedBusy(
  blocks: readonly { start: number; end: number }[],
  from: number,
  to: number
) {
  const sorted = blocks
    .flatMap((block) => {
      const start = Math.max(block.start, from);
      const end = Math.min(block.end, to);

      return end > start ? [{ start, end }] : [];
    })
    .toSorted((a, b) => a.start - b.start);

  const merged: { start: number; end: number }[] = [];

  for (const block of sorted) {
    const last = merged.at(-1);

    if (last && block.start <= last.end) {
      last.end = Math.max(last.end, block.end);
    } else {
      merged.push({ ...block });
    }
  }

  return merged;
}

/** One guest's VFREEBUSY reply (METHOD:REPLY), busy time only. */
export function freeBusyReply(
  request: FreeBusyRequest,
  attendee: string,
  busy: readonly { start: number; end: number }[]
) {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//OpenWorkspace//Calendar//EN",
    "METHOD:REPLY",
    "BEGIN:VFREEBUSY",
    ...(request.uid === "" ? [] : [`UID:${request.uid}`]),
    `DTSTAMP:${utc(Date.now())}`,
    `DTSTART:${utc(request.from)}`,
    `DTEND:${utc(request.to)}`,
    ...(request.organizer === null
      ? []
      : [`ORGANIZER:mailto:${request.organizer}`]),
    `ATTENDEE:mailto:${attendee}`,
    ...busy.map((block) =>
      foldLine(`FREEBUSY;FBTYPE=BUSY:${utc(block.start)}/${utc(block.end)}`)
    ),
    "END:VFREEBUSY",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}
