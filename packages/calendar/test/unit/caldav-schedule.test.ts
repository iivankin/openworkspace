import { describe, expect, it } from "bun:test";

import { freeBusyRequest, mergedBusy } from "../../worker/caldav-schedule.ts";

const request = (...lines: string[]) =>
  ["BEGIN:VCALENDAR", ...lines, "END:VCALENDAR"].join("\r\n");

const query = (...lines: string[]) =>
  request("METHOD:REQUEST", "BEGIN:VFREEBUSY", ...lines, "END:VFREEBUSY");

describe("freeBusyRequest", () => {
  it.each([
    [
      "Apple's request",
      query(
        "UID:4FD3AD926350",
        "DTSTART:20270701T000000Z",
        "DTEND:20270702T000000Z",
        "ORGANIZER;CN=Sam:mailto:Sam@Acme.test",
        "ATTENDEE;CN=Lee;CUTYPE=INDIVIDUAL:mailto:lee@acme.test",
        "ATTENDEE:MAILTO:LEE@acme.test",
        "ATTENDEE:mailto:kate@partner.example"
      ),
      {
        uid: "4FD3AD926350",
        from: Date.UTC(2027, 6, 1),
        to: Date.UTC(2027, 6, 2),
        organizer: "sam@acme.test",
        attendees: ["lee@acme.test", "kate@partner.example"],
      },
    ],
    [
      "local times in a zone",
      query(
        "DTSTART;TZID=Europe/Berlin:20270701T090000",
        "DTEND;TZID=Europe/Berlin:20270701T170000",
        "ATTENDEE:mailto:lee@acme.test"
      ),
      {
        uid: "",
        from: Date.UTC(2027, 6, 1, 7),
        to: Date.UTC(2027, 6, 1, 15),
        organizer: null,
        attendees: ["lee@acme.test"],
      },
    ],
    [
      "a range longer than 400 days, cut there",
      query("DTSTART:20270101T000000Z", "DTEND:20300101T000000Z"),
      {
        uid: "",
        from: Date.UTC(2027, 0, 1),
        to: Date.UTC(2027, 0, 1) + 400 * 24 * 60 * 60 * 1000,
        organizer: null,
        attendees: [],
      },
    ],
  ])("reads %s", (_, source, expected) => {
    expect(freeBusyRequest(source)).toEqual(expected);
  });

  it.each([
    [
      "no METHOD:REQUEST",
      request(
        "BEGIN:VFREEBUSY",
        "DTSTART:20270701T000000Z",
        "DTEND:20270702T000000Z",
        "END:VFREEBUSY"
      ),
    ],
    [
      "an end before the start",
      query("DTSTART:20270702T000000Z", "DTEND:20270701T000000Z"),
    ],
    ["no end", query("DTSTART:20270701T000000Z")],
    ["no VFREEBUSY", request("METHOD:REQUEST")],
    ["not iCalendar", "<xml/>"],
  ])("refuses %s", (_, source) => {
    expect(freeBusyRequest(source)).toBeNull();
  });
});

describe("mergedBusy", () => {
  const from = 0;
  const to = 100;

  it.each([
    ["nothing", [], []],
    [
      "touching blocks, as one",
      [
        { start: 10, end: 20 },
        { start: 20, end: 30 },
      ],
      [{ start: 10, end: 30 }],
    ],
    [
      "overlapping and out of order",
      [
        { start: 40, end: 60 },
        { start: 10, end: 20 },
        { start: 15, end: 45 },
      ],
      [{ start: 10, end: 60 }],
    ],
    [
      "one inside another",
      [
        { start: 10, end: 50 },
        { start: 20, end: 30 },
      ],
      [{ start: 10, end: 50 }],
    ],
    [
      "cut to the range, and what's outside dropped",
      [
        { start: -20, end: 5 },
        { start: 95, end: 130 },
        { start: 120, end: 140 },
        { start: -10, end: -5 },
      ],
      [
        { start: 0, end: 5 },
        { start: 95, end: 100 },
      ],
    ],
    [
      "apart, kept apart",
      [
        { start: 10, end: 20 },
        { start: 21, end: 30 },
      ],
      [
        { start: 10, end: 20 },
        { start: 21, end: 30 },
      ],
    ],
  ])("merges %s", (_, blocks, expected) => {
    expect(mergedBusy(blocks, from, to)).toEqual(expected);
  });
});
