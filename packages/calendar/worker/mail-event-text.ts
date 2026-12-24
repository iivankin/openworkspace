import { z } from "zod";

import {
  DAY_MS,
  isoDate,
  isTimeZone,
  parseIsoDate,
  zonedToUtc,
} from "../shared/time.ts";
import { readCalendar } from "./ics.ts";

/**
 * Reading an appointment out of a message, before any model: the calendar
 * file attached to it, schema.org markup (the JSON-LD Gmail reads for
 * bookings and tickets), and the times these or the model give.
 */

/** An appointment as a message gives it; times as `normalizeWhen` keeps them. */
export type FoundEvent = {
  readonly title: string;
  readonly start: string;
  readonly end: string | null;
  readonly timeZone: string | null;
  readonly location: string;
};

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

const DATE_TIME =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/u;

/**
 * A time as kept: "2026-12-25" (a day), "2026-12-25T13:30" (a clock time,
 * in the event's zone), or "2026-12-25T13:30:00+01:00" (an instant); null
 * for anything else.
 */
export function normalizeWhen(value: string | undefined) {
  if (value === undefined) return null;
  const text = value.trim();

  if (DATE.test(text)) return parseIsoDate(text) === null ? null : text;
  const match = DATE_TIME.exec(text);

  if (!match) return null;
  const [, day = "", hour = "", minute = "", second = "00", zone] = match;

  if (parseIsoDate(day) === null || Number(hour) > 23 || Number(minute) > 59) {
    return null;
  }

  if (zone === undefined) return `${day}T${hour}:${minute}`;

  const offset = zone === "Z" ? "Z" : `${zone.slice(0, 3)}:${zone.slice(-2)}`;

  return `${day}T${hour}:${minute}:${second}${offset}`;
}

/**
 * The instants a found event covers, for a reader in `readerZone`: a day
 * runs midnight to midnight (as all-day events are kept, in UTC), a clock
 * time is in the event's zone or else the reader's. An event without an end
 * lasts an hour; null when the times can't be read or end before they start.
 */
export function instantsOf(
  event: Pick<FoundEvent, "start" | "end" | "timeZone">,
  readerZone: string
) {
  const zone =
    event.timeZone !== null && isTimeZone(event.timeZone)
      ? event.timeZone
      : readerZone;

  const day = parseIsoDate(event.start);

  if (day !== null) {
    const endDay = event.end === null ? null : parseIsoDate(event.end);

    // An end date is the last day, as people write it ("Dec 25 – 27").
    const end =
      endDay === null || endDay < day ? day + DAY_MS : endDay + DAY_MS;

    return { allDay: true, start: day, end, timeZone: zone };
  }

  const start = instant(event.start, zone);

  if (start === null) return null;
  const end = event.end === null ? null : instant(event.end, zone);

  if (end !== null && end < start) return null;

  return {
    allDay: false,
    start,
    end: end ?? start + 3_600_000,
    timeZone: zone,
  };
}

function instant(value: string, zone: string) {
  const match = DATE_TIME.exec(value);

  if (!match) return null;

  if (match[5] !== undefined) {
    const ms = Date.parse(value);

    return Number.isFinite(ms) ? ms : null;
  }

  const [year, month, day] = (match[1] ?? "").split("-").map(Number);

  return zonedToUtc(
    {
      year: year ?? 0,
      month: month ?? 0,
      day: day ?? 0,
      hour: Number(match[2]),
      minute: Number(match[3]),
      second: Number(match[4] ?? 0),
    },
    zone
  );
}

/** UTC under a name files don't use: a time in no zone reads as in it. */
const NO_ZONE = "Etc/GMT";

/**
 * The appointment a calendar file is for, when it's for one: a file of
 * several (both ways of a trip, a season's matches) or a series isn't one
 * to add.
 */
export function fileEvent(text: string) {
  const calendar = readCalendar(text, NO_ZONE);
  const event = calendar?.events[0];

  if (
    !event ||
    calendar.events.length + calendar.skipped.length > 1 ||
    event.rrule !== null ||
    event.status === "cancelled"
  ) {
    return null;
  }

  const { start, end, allDay, timeZone } = event;
  const floating = timeZone === NO_ZONE;

  const time = (ms: number) =>
    normalizeWhen(
      new Date(ms).toISOString().slice(0, floating ? 16 : undefined)
    );

  const from = allDay ? isoDate(start) : time(start);

  if (from === null) return null;

  return {
    title: event.title.replaceAll(/\s+/gu, " ").slice(0, 200),
    start: from,
    // The last day; and one that ends as it starts gave no end.
    end: allDay ? isoDate(end - DAY_MS) : end === start ? null : time(end),
    timeZone: allDay || floating || timeZone === "UTC" ? null : timeZone,
    location: event.location.slice(0, 300),
  } satisfies FoundEvent;
}

// schema.org, as JSON-LD: what a node may say, every field optional, and
// anything else (numbers where text goes, unknown shapes) left out.

type LdNode = {
  readonly types: readonly string[];
  readonly graph: readonly LdNode[];
  readonly name?: string | undefined;
  readonly url?: string | undefined;
  readonly reservationStatus?: string | undefined;
  readonly eventStatus?: string | undefined;
  readonly iataCode?: string | undefined;
  readonly flightNumber?: string | undefined;
  readonly streetAddress?: string | undefined;
  readonly addressLocality?: string | undefined;
  readonly startDate?: string | undefined;
  readonly endDate?: string | undefined;
  readonly startTime?: string | undefined;
  readonly endTime?: string | undefined;
  readonly departureTime?: string | undefined;
  readonly arrivalTime?: string | undefined;
  readonly checkinTime?: string | undefined;
  readonly checkinDate?: string | undefined;
  readonly checkoutTime?: string | undefined;
  readonly checkoutDate?: string | undefined;
  readonly pickupTime?: string | undefined;
  readonly dropoffTime?: string | undefined;
  readonly reservationFor?: LdNode | undefined;
  readonly airline?: LdNode | undefined;
  readonly departureAirport?: LdNode | undefined;
  readonly arrivalAirport?: LdNode | undefined;
  readonly departureStation?: LdNode | undefined;
  readonly arrivalStation?: LdNode | undefined;
  readonly departureBusStop?: LdNode | undefined;
  readonly arrivalBusStop?: LdNode | undefined;
  readonly location?: LdNode | undefined;
  readonly pickupLocation?: LdNode | undefined;
  readonly address?: LdNode | undefined;
  readonly addressCountry?: LdNode | undefined;
};

const optional = <T extends z.ZodType>(schema: T) =>
  schema.optional().catch(undefined);

const trimmed = z.string().trim();
const someText = optional(trimmed);

const types = z
  .union([trimmed.transform((type) => [type]), z.array(trimmed.catch(""))])
  .catch([])
  // "https://schema.org/Event", "schema:Event": the name alone.
  .transform((list) =>
    list.filter(Boolean).map((type) => type.replace(/^.*[/:]/u, ""))
  );

const ldNode: z.ZodType<LdNode> = z.lazy(() => {
  const node = optional(ldNode);
  const place = optional(ldPlace);

  return z
    .object({
      "@type": types,
      "@graph": ldDocument,
      name: someText,
      url: someText,
      reservationStatus: someText,
      eventStatus: someText,
      iataCode: someText,
      flightNumber: someText,
      streetAddress: someText,
      addressLocality: someText,
      startDate: someText,
      endDate: someText,
      startTime: someText,
      endTime: someText,
      departureTime: someText,
      arrivalTime: someText,
      checkinTime: someText,
      checkinDate: someText,
      checkoutTime: someText,
      checkoutDate: someText,
      pickupTime: someText,
      dropoffTime: someText,
      reservationFor: node,
      airline: node,
      departureAirport: node,
      arrivalAirport: node,
      departureStation: node,
      arrivalStation: node,
      departureBusStop: node,
      arrivalBusStop: node,
      location: place,
      pickupLocation: place,
      address: place,
      addressCountry: place,
    })
    .transform(({ "@type": kinds, "@graph": graph, ...rest }) => ({
      ...rest,
      types: kinds,
      graph,
    }));
});

/** Text where a node may go: a node with that name. */
const plain = (name: string) =>
  ({ types: [], graph: [], name }) satisfies LdNode;

/** A place, address or country: a node, text, or the first of a list. */
const ldPlace: z.ZodType<LdNode> = z.lazy(() => {
  const one = z.union([trimmed.transform(plain), ldNode]);

  return z.union([
    one,
    z
      .array(one)
      .min(1)
      .transform((list) => list[0] ?? plain("")),
  ]);
});

/** Every node in a JSON-LD document: top level, in arrays and in `@graph`. */
const ldDocument: z.ZodType<readonly LdNode[]> = z.lazy(() =>
  z
    .union([
      z.array(ldDocument.catch([])).transform((lists) => lists.flat()),
      ldNode.transform((node) => [node, ...node.graph]),
    ])
    .catch([])
);

const LD_TYPE = /\btype\s*=\s*["']?application\/ld\+json\b/iu;

/** At most this much of a script tag before its `>` is read. */
const MAX_TAG = 1000;

/**
 * What's inside each JSON-LD script of a message. Scanned forward once, as
 * anyone can send a message: a pattern over the whole of it takes minutes
 * on a megabyte of unclosed tags.
 *
 * @yields {string} Each script's text.
 */
function* ldScripts(html: string) {
  const open = /<script\b/giu;
  const close = /<\/script>/giu;

  while (open.test(html)) {
    const tag = open.lastIndex;
    const start = html.indexOf(">", tag);

    if (start === -1) return;
    close.lastIndex = start;
    const end = close.exec(html)?.index;

    if (end === undefined) return;

    if (LD_TYPE.test(html.slice(tag, Math.min(start, tag + MAX_TAG)))) {
      yield html.slice(start + 1, end);
    }

    open.lastIndex = end;
  }
}

const addressText = (address: LdNode) =>
  [address.streetAddress, address.addressLocality, address.addressCountry?.name]
    .filter(Boolean)
    .join(", ");

/** A Place, PostalAddress, VirtualLocation or plain text, as one line. */
function placeText(place: LdNode | undefined) {
  if (place === undefined) return "";

  // A PostalAddress itself, or a Place with one.
  if (place.types.includes("PostalAddress")) return addressText(place);

  const line = [place.name, place.address && addressOf(place.address)]
    .filter(Boolean)
    .join(", ");

  return line || (place.url ?? "");
}

/** A Place's address: a PostalAddress, or text (a node with that name). */
const addressOf = (address: LdNode) =>
  address.types.includes("PostalAddress")
    ? addressText(address)
    : (address.name ?? "");

const named = (node: LdNode | undefined) => node?.name ?? node?.iataCode ?? "";

/** An appointment from its parts, if it has a title and a start. */
function found(
  title: string,
  start: string | undefined,
  end: string | undefined,
  location: string
) {
  const from = normalizeWhen(start);

  return title !== "" && from !== null
    ? ({
        title: title.slice(0, 200),
        start: from,
        end: normalizeWhen(end),
        timeZone: null,
        location: location.slice(0, 300),
      } satisfies FoundEvent)
    : null;
}

/** "http://schema.org/ReservationCancelled", "EventCancelled", "Cancelled". */
const isCancelled = (node: LdNode | undefined) =>
  [node?.reservationStatus, node?.eventStatus].some(
    (status) => status !== undefined && /cancell?ed$/iu.test(status)
  );

function eventOf(node: LdNode) {
  const { types: kinds, reservationFor: trip } = node;

  // The mail that says it's off names the same booking and times.
  if (isCancelled(node) || isCancelled(trip)) return null;

  if (kinds.includes("FlightReservation") && trip) {
    const from = named(trip.departureAirport);
    const to = named(trip.arrivalAirport);
    const number = `${trip.airline?.iataCode ?? ""}${trip.flightNumber ?? ""}`;

    return found(
      ["Flight", number, from && to ? `${from} → ${to}` : ""]
        .filter(Boolean)
        .join(" "),
      trip.departureTime,
      trip.arrivalTime,
      placeText(trip.departureAirport)
    );
  }

  if (
    (kinds.includes("TrainReservation") || kinds.includes("BusReservation")) &&
    trip
  ) {
    const train = kinds.includes("TrainReservation");

    const from = named(train ? trip.departureStation : trip.departureBusStop);

    const to = named(train ? trip.arrivalStation : trip.arrivalBusStop);

    return found(
      [train ? "Train" : "Bus", from && to ? `${from} → ${to}` : ""]
        .filter(Boolean)
        .join(" "),
      trip.departureTime,
      trip.arrivalTime,
      from
    );
  }

  if (kinds.includes("LodgingReservation")) {
    const hotel = named(trip);

    return found(
      hotel ? `Stay at ${hotel}` : "Stay",
      node.checkinTime ?? node.checkinDate,
      node.checkoutTime ?? node.checkoutDate,
      placeText(trip)
    );
  }

  if (kinds.includes("RentalCarReservation")) {
    return found(
      "Car rental",
      node.pickupTime,
      node.dropoffTime,
      placeText(node.pickupLocation)
    );
  }

  if (kinds.some((kind) => kind.endsWith("Reservation")) && trip) {
    // EventReservation, FoodEstablishmentReservation and the rest: the thing
    // reserved, with the reservation's own times when the thing has none.
    return found(
      trip.name ?? "",
      trip.startDate ?? node.startTime,
      trip.endDate ?? node.endTime,
      placeText(trip.location ?? trip)
    );
  }

  if (kinds.some((kind) => kind === "Event" || kind.endsWith("Event"))) {
    return found(
      node.name ?? "",
      node.startDate,
      node.endDate,
      placeText(node.location)
    );
  }

  return null;
}

const jsonText = z.string().transform((body, context) => {
  try {
    return z.json().parse(JSON.parse(body));
  } catch {
    context.addIssue({ code: "custom", message: "not JSON" });

    return z.NEVER;
  }
});

/** The first appointment a message's schema.org JSON-LD describes, or null. */
export function schemaEvent(html: string) {
  for (const body of ldScripts(html)) {
    // HTML mail may escape the JSON's quotes.
    const parsed = jsonText.safeParse(body.replaceAll("&quot;", '"').trim());

    if (!parsed.success) continue;

    for (const node of ldDocument.parse(parsed.data)) {
      const event = eventOf(node);

      if (event) return event;
    }
  }

  return null;
}
