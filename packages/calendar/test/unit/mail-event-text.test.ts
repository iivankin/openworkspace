import { describe, expect, it } from "bun:test";

import {
  fileEvent,
  instantsOf,
  normalizeWhen,
  schemaEvent,
} from "../../worker/mail-event-text.ts";

describe("normalizeWhen", () => {
  const cases: [string, string | null][] = [
    ["2027-05-14", "2027-05-14"],
    [" 2027-05-14 ", "2027-05-14"],
    ["2027-05-14T19:30", "2027-05-14T19:30"],
    ["2027-05-14 19:30", "2027-05-14T19:30"],
    ["2027-05-14T19:30:15", "2027-05-14T19:30"],
    ["2027-05-14T19:30:00Z", "2027-05-14T19:30:00Z"],
    ["2027-05-14T19:30:00.000Z", "2027-05-14T19:30:00Z"],
    ["2027-05-14T19:30:00+02:00", "2027-05-14T19:30:00+02:00"],
    ["2027-05-14T19:30+0200", "2027-05-14T19:30:00+02:00"],
    ["2027-05-14T19:30:00-05:30", "2027-05-14T19:30:00-05:30"],
    ["2027-02-30", null],
    ["2027-13-01", null],
    ["2027-05-14T24:00", null],
    ["2027-05-14T19:60", null],
    ["14.05.2027", null],
    ["May 14, 2027", null],
    ["", null],
  ];

  for (const [input, expected] of cases) {
    it(`${JSON.stringify(input)} → ${JSON.stringify(expected)}`, () => {
      expect(normalizeWhen(input)).toBe(expected);
    });
  }
});

/** A ticket's file: a VCALENDAR of VEVENTs with these lines. */
const file = (...items: string[][]) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "METHOD:PUBLISH",
    ...items.flatMap((lines, index) => [
      "BEGIN:VEVENT",
      `UID:ticket-${index}@example.com`,
      ...lines,
      "END:VEVENT",
    ]),
    "END:VCALENDAR",
  ].join("\r\n");

describe("fileEvent", () => {
  const cases: [string, string, ReturnType<typeof fileEvent>][] = [
    [
      "a time in UTC",
      file([
        "SUMMARY:Concert",
        "LOCATION:Hall 2",
        "DTSTART:20270514T173000Z",
        "DTEND:20270514T193000Z",
      ]),
      {
        title: "Concert",
        start: "2027-05-14T17:30:00Z",
        end: "2027-05-14T19:30:00Z",
        timeZone: null,
        location: "Hall 2",
      },
    ],
    [
      "a time in a zone",
      file([
        "SUMMARY:Concert",
        "DTSTART;TZID=Asia/Tokyo:20270514T190000",
        "DTEND;TZID=Asia/Tokyo:20270514T210000",
      ]),
      {
        title: "Concert",
        start: "2027-05-14T10:00:00Z",
        end: "2027-05-14T12:00:00Z",
        timeZone: "Asia/Tokyo",
        location: "",
      },
    ],
    [
      "a time in no zone, left for the reader's",
      file([
        "SUMMARY:Concert",
        "DTSTART:20270514T190000",
        "DTEND:20270514T210000",
      ]),
      {
        title: "Concert",
        start: "2027-05-14T19:00",
        end: "2027-05-14T21:00",
        timeZone: null,
        location: "",
      },
    ],
    [
      "a start alone",
      file(["SUMMARY:Check-up", "DTSTART:20270514T173000Z"]),
      {
        title: "Check-up",
        start: "2027-05-14T17:30:00Z",
        end: null,
        timeZone: null,
        location: "",
      },
    ],
    [
      "days, to the last one",
      file([
        "SUMMARY:Fair",
        "DTSTART;VALUE=DATE:20270514",
        "DTEND;VALUE=DATE:20270517",
      ]),
      {
        title: "Fair",
        start: "2027-05-14",
        end: "2027-05-16",
        timeZone: null,
        location: "",
      },
    ],
    [
      "two events",
      file(
        ["SUMMARY:There", "DTSTART:20270514T173000Z"],
        ["SUMMARY:Back", "DTSTART:20270516T173000Z"]
      ),
      null,
    ],
    [
      "a series",
      file([
        "SUMMARY:Class",
        "DTSTART:20270514T173000Z",
        "RRULE:FREQ=WEEKLY;COUNT=8",
      ]),
      null,
    ],
    [
      "a cancelled event",
      file(["SUMMARY:Concert", "STATUS:CANCELLED", "DTSTART:20270514T173000Z"]),
      null,
    ],
    ["no calendar", "See you on Friday", null],
  ];

  for (const [name, input, expected] of cases) {
    it(name, () => {
      expect(fileEvent(input)).toEqual(expected);
    });
  }
});

describe("instantsOf", () => {
  const cases: [
    string,
    { start: string; end: string | null; timeZone: string | null },
    string,
    ReturnType<typeof instantsOf>,
  ][] = [
    [
      "a clock time, in the reader's zone",
      { start: "2027-05-14T19:30", end: null, timeZone: null },
      "Europe/Belgrade",
      {
        allDay: false,
        start: Date.parse("2027-05-14T17:30:00Z"),
        end: Date.parse("2027-05-14T18:30:00Z"),
        timeZone: "Europe/Belgrade",
      },
    ],
    [
      "a clock time, in the zone the message names",
      {
        start: "2027-05-14T09:00",
        end: "2027-05-14T09:45",
        timeZone: "Asia/Tokyo",
      },
      "Europe/Belgrade",
      {
        allDay: false,
        start: Date.parse("2027-05-14T00:00:00Z"),
        end: Date.parse("2027-05-14T00:45:00Z"),
        timeZone: "Asia/Tokyo",
      },
    ],
    [
      "an instant, whatever the zone",
      {
        start: "2027-05-14T19:30:00+02:00",
        end: "2027-05-14T21:30:00+02:00",
        timeZone: null,
      },
      "UTC",
      {
        allDay: false,
        start: Date.parse("2027-05-14T17:30:00Z"),
        end: Date.parse("2027-05-14T19:30:00Z"),
        timeZone: "UTC",
      },
    ],
    [
      "a zone that isn't one: the reader's",
      { start: "2027-05-14T10:00", end: null, timeZone: "Mars/Olympus" },
      "UTC",
      {
        allDay: false,
        start: Date.parse("2027-05-14T10:00:00Z"),
        end: Date.parse("2027-05-14T11:00:00Z"),
        timeZone: "UTC",
      },
    ],
    [
      "a day",
      { start: "2027-05-14", end: null, timeZone: null },
      "Europe/Belgrade",
      {
        allDay: true,
        start: Date.parse("2027-05-14T00:00:00Z"),
        end: Date.parse("2027-05-15T00:00:00Z"),
        timeZone: "Europe/Belgrade",
      },
    ],
    [
      "days, to the end of the last",
      { start: "2027-05-14", end: "2027-05-16", timeZone: null },
      "UTC",
      {
        allDay: true,
        start: Date.parse("2027-05-14T00:00:00Z"),
        end: Date.parse("2027-05-17T00:00:00Z"),
        timeZone: "UTC",
      },
    ],
    [
      "an end day before the start: one day",
      { start: "2027-05-14", end: "2027-05-10", timeZone: null },
      "UTC",
      {
        allDay: true,
        start: Date.parse("2027-05-14T00:00:00Z"),
        end: Date.parse("2027-05-15T00:00:00Z"),
        timeZone: "UTC",
      },
    ],
    [
      "an end before the start",
      { start: "2027-05-14T10:00", end: "2027-05-14T09:00", timeZone: null },
      "UTC",
      null,
    ],
    [
      "a start that isn't a time",
      { start: "tomorrow", end: null, timeZone: null },
      "UTC",
      null,
    ],
  ];

  for (const [name, event, zone, expected] of cases) {
    it(name, () => {
      expect(instantsOf(event, zone)).toEqual(expected);
    });
  }
});

/** A message's HTML with this JSON-LD. */
const ld = (json: string) =>
  `<html><head><script type="application/ld+json">${json}</script></head><body></body></html>`;

describe("schemaEvent", () => {
  const cases: [string, string, ReturnType<typeof schemaEvent>][] = [
    [
      "a restaurant table",
      ld(
        JSON.stringify({
          "@context": "https://schema.org",
          "@type": "FoodEstablishmentReservation",
          reservationFor: {
            "@type": "FoodEstablishment",
            name: "Trattoria Sole",
            address: {
              "@type": "PostalAddress",
              streetAddress: "Knez Mihailova 12",
              addressLocality: "Belgrade",
            },
          },
          startTime: "2027-05-14T19:30:00+02:00",
        })
      ),
      {
        title: "Trattoria Sole",
        start: "2027-05-14T19:30:00+02:00",
        end: null,
        timeZone: null,
        location: "Trattoria Sole, Knez Mihailova 12, Belgrade",
      },
    ],
    [
      "a flight",
      ld(
        JSON.stringify({
          "@context": "http://schema.org",
          "@type": "FlightReservation",
          reservationFor: {
            "@type": "Flight",
            flightNumber: "110",
            airline: { "@type": "Airline", name: "Air Serbia", iataCode: "JU" },
            departureAirport: {
              "@type": "Airport",
              name: "Belgrade",
              iataCode: "BEG",
            },
            arrivalAirport: {
              "@type": "Airport",
              name: "Paris CDG",
              iataCode: "CDG",
            },
            departureTime: "2027-06-01T07:10:00+02:00",
            arrivalTime: "2027-06-01T09:40:00+02:00",
          },
        })
      ),
      {
        title: "Flight JU110 Belgrade → Paris CDG",
        start: "2027-06-01T07:10:00+02:00",
        end: "2027-06-01T09:40:00+02:00",
        timeZone: null,
        location: "Belgrade",
      },
    ],
    [
      "a train",
      ld(
        JSON.stringify({
          "@type": "TrainReservation",
          reservationFor: {
            "@type": "TrainTrip",
            departureStation: { "@type": "TrainStation", name: "Novi Sad" },
            arrivalStation: { "@type": "TrainStation", name: "Beograd Centar" },
            departureTime: "2027-06-02T08:00",
            arrivalTime: "2027-06-02T08:36",
          },
        })
      ),
      {
        title: "Train Novi Sad → Beograd Centar",
        start: "2027-06-02T08:00",
        end: "2027-06-02T08:36",
        timeZone: null,
        location: "Novi Sad",
      },
    ],
    [
      "a hotel stay, by days",
      ld(
        JSON.stringify({
          "@type": "LodgingReservation",
          reservationFor: {
            "@type": "LodgingBusiness",
            name: "Hotel Moskva",
            address: "Terazije 20, Belgrade",
          },
          checkinDate: "2027-07-10",
          checkoutDate: "2027-07-12",
        })
      ),
      {
        title: "Stay at Hotel Moskva",
        start: "2027-07-10",
        end: "2027-07-12",
        timeZone: null,
        location: "Hotel Moskva, Terazije 20, Belgrade",
      },
    ],
    [
      "an event in a @graph, among other nodes",
      ld(
        JSON.stringify({
          "@context": "https://schema.org",
          "@graph": [
            { "@type": "Organization", name: "Exit" },
            {
              "@type": "MusicEvent",
              name: "Exit Festival",
              startDate: "2027-07-08",
              endDate: "2027-07-11",
              location: { "@type": "Place", name: "Petrovaradin Fortress" },
            },
          ],
        })
      ),
      {
        title: "Exit Festival",
        start: "2027-07-08",
        end: "2027-07-11",
        timeZone: null,
        location: "Petrovaradin Fortress",
      },
    ],
    [
      "an online event",
      ld(
        JSON.stringify([
          {
            "@type": "Event",
            name: "Webinar: Q3 results",
            startDate: "2027-09-01T16:00:00Z",
            location: {
              "@type": "VirtualLocation",
              url: "https://meet.example/q3",
            },
          },
        ])
      ),
      {
        title: "Webinar: Q3 results",
        start: "2027-09-01T16:00:00Z",
        end: null,
        timeZone: null,
        location: "https://meet.example/q3",
      },
    ],
    [
      "an order, no appointment",
      ld(
        JSON.stringify({
          "@type": "Order",
          orderNumber: "1",
          orderDate: "2027-05-01",
        })
      ),
      null,
    ],
    [
      "a flight that was cancelled",
      ld(
        JSON.stringify({
          "@type": "FlightReservation",
          reservationStatus: "http://schema.org/ReservationCancelled",
          reservationFor: {
            "@type": "Flight",
            flightNumber: "110",
            departureTime: "2027-06-01T07:10:00+02:00",
          },
        })
      ),
      null,
    ],
    [
      "a ticket to a concert that was cancelled",
      ld(
        JSON.stringify({
          "@type": "EventReservation",
          reservationStatus: "https://schema.org/ReservationConfirmed",
          reservationFor: {
            "@type": "MusicEvent",
            name: "Exit Festival",
            startDate: "2027-07-08",
            eventStatus: "https://schema.org/EventCancelled",
          },
        })
      ),
      null,
    ],
    [
      "one table cancelled, another booked",
      ld(
        JSON.stringify([
          {
            "@type": "FoodEstablishmentReservation",
            reservationStatus: "Cancelled",
            reservationFor: { name: "Trattoria Sole" },
            startTime: "2027-05-14T19:30",
          },
          {
            "@type": "FoodEstablishmentReservation",
            reservationStatus: "http://schema.org/Confirmed",
            reservationFor: { name: "Trattoria Luna" },
            startTime: "2027-05-15T19:30",
          },
        ])
      ),
      {
        title: "Trattoria Luna",
        start: "2027-05-15T19:30",
        end: null,
        timeZone: null,
        location: "Trattoria Luna",
      },
    ],
    [
      "an event without a time",
      ld(
        JSON.stringify({
          "@type": "Event",
          name: "Sometime",
          startDate: "soon",
        })
      ),
      null,
    ],
    [
      "markup that isn't JSON",
      '<script type="application/ld+json">{"@type": "Event",</script>',
      null,
    ],
    ["no markup", "<p>Dinner on Friday at 19:30</p>", null],
  ];

  for (const [name, html, expected] of cases) {
    it(name, () => {
      expect(schemaEvent(html)).toEqual(expected);
    });
  }

  // Anyone can send these; read more than once over, they take minutes and
  // the test times out.
  for (const piece of ["<script type=application/ld+json>", "<script type "]) {
    it(`reads megabytes of ${piece}`, () => {
      const html = piece.repeat(Math.ceil(4_000_000 / piece.length));

      expect(schemaEvent(html)).toBeNull();
    });
  }
});
