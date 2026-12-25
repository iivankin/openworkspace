import { describe, expect, it } from "bun:test";

import {
  foldLine,
  parseDuration,
  parseLine,
  plainDescription,
  readable,
  readCalendar,
  unescapeText,
  vtimezone,
  writeCalendar,
  zoneOf,
} from "../../worker/ics.ts";

const iso = (ms: number) => new Date(ms).toISOString();

const calendar = (...lines: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", ...lines, "END:VCALENDAR"].join("\r\n");

const vevent = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"];

describe("content lines", () => {
  it.each([
    ["SUMMARY:Standup", { name: "SUMMARY", params: {}, value: "Standup" }],
    [
      'ATTENDEE;CN="Doe, Jane";PARTSTAT=ACCEPTED:mailto:jane@example.com',
      {
        name: "ATTENDEE",
        params: { CN: "Doe, Jane", PARTSTAT: "ACCEPTED" },
        value: "mailto:jane@example.com",
      },
    ],
    [
      'X-A;P="a:b;c":v:w',
      { name: "X-A", params: { P: "a:b;c" }, value: "v:w" },
    ],
    [
      "DTSTART;TZID=Europe/Berlin:20261224T090000",
      {
        name: "DTSTART",
        params: { TZID: "Europe/Berlin" },
        value: "20261224T090000",
      },
    ],
    [
      "dtstart;value=date:20261224",
      { name: "DTSTART", params: { VALUE: "date" }, value: "20261224" },
    ],
    ["MEMBER=a,b:x", { name: "MEMBER=A,B", params: {}, value: "x" }],
    [
      'X;LIST=a,"b,c",d:v',
      { name: "X", params: { LIST: "a,b,c,d" }, value: "v" },
    ],
  ])("%s", (line, expected) => {
    const parsed = parseLine(line);

    expect(
      parsed && { ...parsed, params: Object.fromEntries(parsed.params) }
    ).toEqual(expected);
  });

  it.each([["NOCOLON"], ['X;P="unclosed:value'], [":value"]])(
    "%s is no line",
    (line) => {
      expect(parseLine(line)).toBeNull();
    }
  );

  // Quadratic splitting would hang here past the test's timeout.
  it("a line of many semicolons still reads", () => {
    expect(parseLine(`X${";".repeat(200_000)}:v`)?.value).toBe("v");
  });

  it.each([
    ["Line one\\nLine two", "Line one\nLine two"],
    ["a\\, b\\; c\\\\d", "a, b; c\\d"],
    ["\\N", "\n"],
  ])("%s unescapes to %j", (input, expected) => {
    expect(unescapeText(input)).toBe(expected);
  });

  it.each([
    ["PT15M", 900_000],
    ["-PT15M", -900_000],
    ["P1D", 86_400_000],
    ["-P1DT2H", -93_600_000],
    ["P2W", 1_209_600_000],
    ["PT1H30M", 5_400_000],
    ["P", null],
    ["PT", null],
    ["15M", null],
  ])("duration %s is %p ms", (input, expected) => {
    expect(parseDuration(input)).toBe(expected);
  });

  it.each([
    ["Europe/Berlin", "Europe/Berlin"],
    ["/Europe/Berlin", "Europe/Berlin"],
    ["W. Europe Standard Time", "Europe/Berlin"],
    ["Pacific Standard Time", "America/Los_Angeles"],
    ["Pacific SA Standard Time", "America/Santiago"],
    ["Mars/Olympus", null],
  ])("TZID %s is %p", (tzid, expected) => {
    expect<string | null>(zoneOf(tzid)).toBe(expected);
  });
});

describe("folding", () => {
  it("leaves a short line alone", () => {
    expect(foldLine("SUMMARY:Standup")).toBe("SUMMARY:Standup");
  });

  it("folds at 75 octets without splitting a character", () => {
    const folded = foldLine(`SUMMARY:${"é".repeat(60)}`);
    const lines = folded.split("\r\n");

    expect(lines.map((line) => new TextEncoder().encode(line).length)).toEqual([
      74, 55,
    ]);
    expect(lines[0]).toBe(`SUMMARY:${"é".repeat(33)}`);
    expect(lines[1]).toBe(` ${"é".repeat(27)}`);
  });
});

describe("reading events", () => {
  it("reads an Outlook invitation", () => {
    const read = readCalendar(
      calendar(
        "METHOD:REQUEST",
        ...vevent(
          "UID:040000008200E00074C5B7101A82E008",
          "SUMMARY;LANGUAGE=en-US:Quarterly review",
          "DTSTART;TZID=W. Europe Standard Time:20261208T140000",
          "DTEND;TZID=W. Europe Standard Time:20261208T150000",
          "LOCATION:Room 2\\, second floor",
          "SEQUENCE:2",
          "ORGANIZER;CN=Kate Morgan:mailto:Kate@Example.com",
          'ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN="Sam B":mailto:sam@acme.test',
          "X-MICROSOFT-SKYPETEAMSMEETINGURL:https://teams.example/meet/1",
          "BEGIN:VALARM",
          "TRIGGER:-PT15M",
          "ACTION:DISPLAY",
          "END:VALARM"
        )
      )
    );

    expect(read?.method).toBe("REQUEST");
    expect(read?.skipped).toEqual([]);
    const event = read?.events[0];

    expect(
      event && { ...event, start: iso(event.start), end: iso(event.end) }
    ).toEqual({
      uid: "040000008200E00074C5B7101A82E008",
      title: "Quarterly review",
      description: "",
      location: "Room 2, second floor",
      url: "",
      start: "2026-12-08T13:00:00.000Z",
      end: "2026-12-08T14:00:00.000Z",
      allDay: false,
      timeZone: "Europe/Berlin",
      rrule: null,
      exdates: [],
      recurrenceId: null,
      status: "confirmed",
      busy: true,
      sequence: 2,
      changedAt: null,
      organizer: { address: "kate@example.com", name: "Kate Morgan" },
      attendees: [
        {
          address: "sam@acme.test",
          name: "Sam B",
          status: "NEEDS-ACTION",
          role: "REQ-PARTICIPANT",
        },
      ],
      selfScheduled: [],
      reminders: [15],
    });
  });

  it("keeps 200 characters of a name, as many as a backup takes", () => {
    const read = readCalendar(
      calendar(
        ...vevent(
          "UID:long",
          "SUMMARY:Review",
          "DTSTART:20261208T140000Z",
          `ORGANIZER;CN=${"n".repeat(201)}:mailto:kate@example.com`
        )
      )
    );

    expect(read?.events[0]?.organizer?.name).toBe("n".repeat(200));
  });

  it("names the attendees an app invites itself (SCHEDULE-AGENT)", () => {
    const read = readCalendar(
      [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT",
        "UID:agent-1",
        "DTSTART:20270101T100000Z",
        "DTEND:20270101T110000Z",
        "SUMMARY:Agents",
        "ATTENDEE;SCHEDULE-AGENT=CLIENT:mailto:Client@Example.com",
        "ATTENDEE;SCHEDULE-AGENT=none:mailto:none@example.com",
        "ATTENDEE;SCHEDULE-AGENT=SERVER:mailto:server@example.com",
        "ATTENDEE:mailto:plain@example.com",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n")
    );

    expect(read?.events[0]?.selfScheduled).toEqual([
      "client@example.com",
      "none@example.com",
    ]);
  });

  it("reads a Google meeting link when there's no location", () => {
    const read = readCalendar(
      calendar(
        ...vevent(
          "UID:abc@google.com",
          "DTSTART:20261208T140000Z",
          "DURATION:PT45M",
          "X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij"
        )
      )
    );

    expect(
      read?.events.map((event) => [event.title, event.location, iso(event.end)])
    ).toEqual([
      [
        "Untitled",
        "https://meet.google.com/abc-defg-hij",
        "2026-12-08T14:45:00.000Z",
      ],
    ]);
  });

  it("reads a repeating all-day event with exceptions and an override", () => {
    const read = readCalendar(
      calendar(
        ...vevent(
          "UID:gym",
          "SUMMARY:Gym",
          "DTSTART;VALUE=DATE:20261207",
          "RRULE:FREQ=WEEKLY;BYDAY=MO",
          "EXDATE;VALUE=DATE:20261214,20261221",
          "TRANSP:TRANSPARENT"
        ),
        ...vevent(
          "UID:gym",
          "SUMMARY:Gym (late)",
          "RECURRENCE-ID;VALUE=DATE:20261228",
          "DTSTART;VALUE=DATE:20261229",
          "STATUS:TENTATIVE"
        )
      )
    );

    expect(
      read?.events.map((event) => ({
        title: event.title,
        allDay: event.allDay,
        end: iso(event.end),
        rrule: event.rrule,
        exdates: event.exdates.map(iso),
        recurrenceId:
          event.recurrenceId === null ? null : iso(event.recurrenceId),
        busy: event.busy,
        status: event.status,
      }))
    ).toEqual([
      {
        title: "Gym",
        allDay: true,
        end: "2026-12-08T00:00:00.000Z",
        rrule: "FREQ=WEEKLY;BYDAY=MO",
        exdates: ["2026-12-14T00:00:00.000Z", "2026-12-21T00:00:00.000Z"],
        recurrenceId: null,
        busy: false,
        status: "confirmed",
      },
      {
        title: "Gym (late)",
        allDay: true,
        end: "2026-12-30T00:00:00.000Z",
        rrule: null,
        exdates: [],
        recurrenceId: "2026-12-28T00:00:00.000Z",
        busy: true,
        status: "tentative",
      },
    ]);
  });

  it.each([
    [["SUMMARY:No uid", "DTSTART:20261208T140000Z"], "It has no usable UID"],
    [["UID:a", "SUMMARY:No start"], "It has no start time"],
    [
      ["UID:a", "SUMMARY:Mars", "DTSTART;TZID=Mars/Olympus:20261208T140000"],
      "Its time zone “Mars/Olympus” isn't known",
    ],
    [
      [
        "UID:a",
        "SUMMARY:Backwards",
        "DTSTART:20261208T140000Z",
        "DTEND:20261208T130000Z",
      ],
      "It ends before it starts",
    ],
    [
      [
        "UID:a",
        "SUMMARY:Rdate",
        "DTSTART:20261208T140000Z",
        "RDATE:20261209T140000Z",
      ],
      "It repeats in a way the calendar can't: RDATE isn't supported",
    ],
    [
      [
        "UID:a",
        "SUMMARY:Hourly",
        "DTSTART:20261208T140000Z",
        "RRULE:FREQ=HOURLY",
      ],
      "It repeats in a way the calendar can't: FREQ=HOURLY isn't supported",
    ],
  ])("skips %j: %s", (lines, reason) => {
    const read = readCalendar(calendar(...vevent(...lines)));

    expect(read?.skipped.map((skipped) => skipped.reason)).toEqual([reason]);
  });

  const rules = (part: string, offset: string, starts: string) => [
    `BEGIN:${part}`,
    `DTSTART:${starts}T020000`,
    `TZOFFSETFROM:+0000`,
    `TZOFFSETTO:${offset}`,
    `END:${part}`,
  ];

  // 9:00 on June 15, 2027 there.
  it.each([
    // As in Berlin.
    [
      [
        ...rules("STANDARD", "+0100", "16011028"),
        ...rules("DAYLIGHT", "+0200", "16010325"),
      ],
      ["2027-06-15T07:00:00.000Z"],
    ],
    // Without summer time, as in Tokyo.
    [rules("STANDARD", "+0900", "16010101"), ["2027-06-15T00:00:00.000Z"]],
    // Summer in January, as in Sydney.
    [
      [
        ...rules("STANDARD", "+1000", "16010401"),
        ...rules("DAYLIGHT", "+1100", "16011007"),
      ],
      ["2027-06-14T23:00:00.000Z"],
    ],
    // No clocks like it anywhere.
    [rules("STANDARD", "+0107", "16010101"), []],
  ])("reads a zone no one knows by its rules: %#", (zone, expected) => {
    const read = readCalendar(
      calendar(
        "BEGIN:VTIMEZONE",
        "TZID:Customized Time Zone",
        ...zone,
        "END:VTIMEZONE",
        ...vevent(
          "UID:a",
          "SUMMARY:Call",
          "DTSTART;TZID=Customized Time Zone:20270615T090000"
        )
      )
    );

    expect(read?.events.map(({ start }) => iso(start))).toEqual(expected);
  });

  it.each([
    ["Bring a < b, and R&amp;D", "Bring a < b, and R&amp;D"],
    [
      'Hallo Sam,<br><br>hier die <b>Agenda</b>:<ul><li>Budget &amp; Plan</li><li>Q&#38;A</li></ul><a href="https://meet.example/a?b=1&amp;c=2">Zum Raum</a>',
      "Hallo Sam,\n\nhier die Agenda:\n- Budget & Plan\n- Q&A\n\nZum Raum (https://meet.example/a?b=1&c=2)",
    ],
    [
      '<p>Join: <a href="https://meet.example/x">meet.example/x</a></p>',
      "Join: https://meet.example/x",
    ],
  ])("the description %j reads as %j", (html, expected) => {
    expect(plainDescription(html)).toBe(expected);
  });

  it.each([
    [
      ["DESCRIPTION:Agenda", "URL:https://meet.example/x"],
      "Agenda\n\nhttps://meet.example/x",
    ],
    [["URL:https://meet.example/x", "LOCATION:https://meet.example/x"], ""],
    [["URL:message:%3Cabc%3E"], ""],
  ])("%j is described as %j", (lines, expected) => {
    const read = readCalendar(
      calendar(...vevent("UID:a", "DTSTART:20261208T140000Z", ...lines))
    );

    expect(read?.events.map((event) => readable(event).description)).toEqual([
      expected,
    ]);
  });

  it.each([
    ["hello"],
    ["BEGIN:VCARD\r\nEND:VCARD"],
    ["BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VCALENDAR"],
  ])("%j isn't a calendar", (text) => {
    expect(readCalendar(text)).toBeNull();
  });

  it("reads an all-day event that ends on its own day as a day long", () => {
    const read = readCalendar(
      calendar(
        ...vevent(
          "UID:1",
          "DTSTART;VALUE=DATE:20261224",
          "DTEND;VALUE=DATE:20261224"
        )
      )
    );

    expect(
      read?.events.map((event) => [iso(event.start), iso(event.end)])
    ).toEqual([["2026-12-24T00:00:00.000Z", "2026-12-25T00:00:00.000Z"]]);
  });

  it("unfolds folded lines", () => {
    const read = readCalendar(
      calendar(
        ...vevent(
          "UID:a",
          "DTSTART:20261208T140000Z",
          "SUMMARY:Long",
          " er title"
        )
      )
    );

    expect(read?.events[0]?.title).toBe("Longer title");
  });
});

describe("writing events", () => {
  const event = {
    uid: "evt_1@acme.test",
    title: "Standup, daily",
    description: "Notes\nhere",
    location: "",
    start: Date.parse("2026-12-07T08:00:00Z"),
    end: Date.parse("2026-12-07T08:15:00Z"),
    allDay: false,
    timeZone: "Europe/Berlin",
    rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
    exdates: [Date.parse("2026-12-08T08:00:00Z")],
    recurrenceId: null,
    status: "confirmed" as const,
    busy: true,
    sequence: 1,
    updatedAt: Date.parse("2026-12-01T10:00:00Z"),
    organizer: { address: "sam@acme.test", name: "Sam Brooks" },
    attendees: [
      {
        address: "kate@acme.test",
        name: null,
        status: "NEEDS-ACTION",
        role: "REQ-PARTICIPANT",
      },
    ],
    reminders: [10],
  };

  it("writes a repeating event in its zone, with the zone's changes", () => {
    const text = writeCalendar([event], { method: "REQUEST" });

    expect(text.split("\r\n")).toEqual([
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//OpenWorkspace//Calendar//EN",
      "CALSCALE:GREGORIAN",
      "METHOD:REQUEST",
      "BEGIN:VTIMEZONE",
      "TZID:Europe/Berlin",
      "BEGIN:DAYLIGHT",
      "DTSTART:20250330T020000",
      "TZOFFSETFROM:+0100",
      "TZOFFSETTO:+0200",
      "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
      "END:DAYLIGHT",
      "BEGIN:STANDARD",
      "DTSTART:20251026T030000",
      "TZOFFSETFROM:+0200",
      "TZOFFSETTO:+0100",
      "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
      "END:STANDARD",
      "END:VTIMEZONE",
      "BEGIN:VEVENT",
      "UID:evt_1@acme.test",
      "DTSTAMP:20261201T100000Z",
      "LAST-MODIFIED:20261201T100000Z",
      "SEQUENCE:1",
      "DTSTART;TZID=Europe/Berlin:20261207T090000",
      "DTEND;TZID=Europe/Berlin:20261207T091500",
      "SUMMARY:Standup\\, daily",
      "DESCRIPTION:Notes\\nhere",
      "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
      "EXDATE;TZID=Europe/Berlin:20261208T090000",
      "STATUS:CONFIRMED",
      "TRANSP:OPAQUE",
      'ORGANIZER;CN="Sam Brooks":mailto:sam@acme.test',
      "ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:kate@a",
      " cme.test",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "DESCRIPTION:Standup\\, daily",
      "TRIGGER:-PT10M",
      "END:VALARM",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ]);
  });

  it("reads back what it wrote", () => {
    const read = readCalendar(writeCalendar([event]));

    expect(read?.events[0]).toEqual({
      uid: event.uid,
      title: event.title,
      description: event.description,
      location: "",
      url: "",
      start: event.start,
      end: event.end,
      allDay: false,
      timeZone: "Europe/Berlin",
      rrule: event.rrule,
      exdates: event.exdates,
      recurrenceId: null,
      status: "confirmed",
      busy: true,
      sequence: 1,
      changedAt: Date.UTC(2026, 11, 1, 10),
      organizer: event.organizer,
      attendees: event.attendees,
      selfScheduled: [],
      reminders: [10],
    });
  });

  // Text from outside (a booking page's guest name) can't start a property of its own.
  it.each<[string, { title?: string; attendeeName?: string }, string]>([
    [
      "a line break in a guest's name",
      { attendeeName: "Eve\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:evil" },
      'ATTENDEE;CN="Eve  END:VEVENT  BEGIN:VEVENT  UID:evil";ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:kate@acme.test',
    ],
    [
      "a quote in a guest's name",
      { attendeeName: 'Eve "the Boss";X-EVIL=1' },
      `ATTENDEE;CN="Eve 'the Boss';X-EVIL=1";ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:kate@acme.test`,
    ],
    [
      "a lone carriage return in a title",
      { title: "Intro\rUID:evil" },
      "SUMMARY:Intro\\nUID:evil",
    ],
    [
      "other control characters in a title",
      { title: "Intro\u0000\u001B call" },
      "SUMMARY:Intro   call",
    ],
  ])("keeps %s on its line", (_, change, line) => {
    const text = writeCalendar([
      {
        ...event,
        rrule: null,
        exdates: [],
        reminders: [],
        title: change.title ?? event.title,
        attendees: event.attendees.map((attendee) => ({
          ...attendee,
          name: change.attendeeName ?? attendee.name,
        })),
      },
    ]).replaceAll("\r\n ", "");

    expect(text.split("\r\n")).toContain(line);
    expect(
      text.split("\r\n").filter((item) => item === "BEGIN:VEVENT")
    ).toEqual(["BEGIN:VEVENT"]);
    expect(text.split("\r\n").some((item) => item.startsWith("UID:evil"))).toBe(
      false
    );
  });

  it("writes a one-off timed event in its zone and an all-day one as dates", () => {
    const lines = writeCalendar([
      {
        ...event,
        rrule: null,
        exdates: [],
        attendees: [],
        organizer: null,
        reminders: [],
      },
      {
        ...event,
        uid: "day",
        allDay: true,
        timeZone: "UTC",
        start: Date.parse("2026-12-24T00:00:00Z"),
        end: Date.parse("2026-12-26T00:00:00Z"),
        rrule: null,
        exdates: [],
        attendees: [],
        organizer: null,
        reminders: [],
      },
    ])
      .split("\r\n")
      .filter((line) => line.startsWith("DTSTART") || line.startsWith("DTEND"));

    expect(lines).toEqual([
      "DTSTART:20250330T020000",
      "DTSTART:20251026T030000",
      "DTSTART;TZID=Europe/Berlin:20261207T090000",
      "DTEND;TZID=Europe/Berlin:20261207T091500",
      "DTSTART;VALUE=DATE:20261224",
      "DTEND;VALUE=DATE:20261226",
    ]);
  });

  it.each([
    [
      "an all-day event's 9:00 on the day",
      ";VALUE=DATE:20261224",
      "PT9H",
      [-540],
      "TRIGGER:PT540M",
    ],
    [
      "an all-day event's 9:00 the day before",
      ";VALUE=DATE:20261224",
      "-PT15H",
      [900],
      "TRIGGER:-PT900M",
    ],
    [
      "an all-day event's at midnight",
      ";VALUE=DATE:20261224",
      "PT0S",
      [0],
      "TRIGGER:-PT0M",
    ],
    [
      "an all-day event's after its day",
      ";VALUE=DATE:20261224",
      "P1D",
      [],
      undefined,
    ],
    [
      "a timed event's after its start",
      ":20261224T100000Z",
      "PT9H",
      [],
      undefined,
    ],
  ])(
    "keeps the alert, if it has a use: %s",
    (_, start, trigger, reminders, written) => {
      const [read] =
        readCalendar(
          calendar(
            ...vevent(
              "UID:a",
              `DTSTART${start}`,
              "BEGIN:VALARM",
              "ACTION:DISPLAY",
              `TRIGGER:${trigger}`,
              "END:VALARM"
            )
          )
        )?.events ?? [];

      expect(read?.reminders).toEqual(reminders);
      expect(
        writeCalendar([{ ...event, ...read }])
          .split("\r\n")
          .find((line) => line.startsWith("TRIGGER"))
      ).toBe(written);
    }
  );
});

describe("a changed occurrence's RECURRENCE-ID", () => {
  // The 9:00 in Berlin of 15 December, made all-day; and the other way round.
  const timed = Date.parse("2026-12-15T08:00:00Z");
  const day = Date.parse("2026-12-15T00:00:00Z");

  const changed = (allDay: boolean, recurrenceId: number) => ({
    uid: "evt_2@acme.test",
    title: "Offsite",
    description: "",
    location: "",
    start: allDay ? day : timed,
    end: allDay ? day + 86_400_000 : timed + 3_600_000,
    allDay,
    timeZone: "Europe/Berlin",
    rrule: null,
    exdates: [],
    recurrenceId,
    status: "confirmed" as const,
    busy: true,
    sequence: 1,
    updatedAt: day,
    organizer: null,
    attendees: [],
    reminders: [],
  });

  const berlin = { allDay: false, timeZone: "Europe/Berlin" };

  it.each([
    [true, timed, berlin, "RECURRENCE-ID;TZID=Europe/Berlin:20261215T090000"],
    // Its series unknown: the instant.
    [true, timed, undefined, "RECURRENCE-ID:20261215T080000Z"],
    [
      false,
      day,
      { allDay: true, timeZone: "Europe/Berlin" },
      "RECURRENCE-ID;VALUE=DATE:20261215",
    ],
  ])("all-day %p at %p, its series %p: %s", (allDay, rid, series, line) => {
    const text = writeCalendar([{ ...changed(allDay, rid), series }]);

    expect(text.split("\r\n")).toContain(line);
    expect(
      readCalendar(text)?.events.map((event) => event.recurrenceId)
    ).toEqual([rid]);
  });
});

describe("vtimezone", () => {
  const cases: [string, string, string[]][] = [
    [
      "America/New_York",
      "2026-06-01",
      [
        "DTSTART:20250309T020000",
        "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
        "DTSTART:20251102T020000",
        "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
      ],
    ],
    [
      "Australia/Sydney",
      "2026-06-01",
      [
        "DTSTART:20250406T030000",
        "RRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=1SU",
        "DTSTART:20251005T020000",
        "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=1SU",
      ],
    ],
    ["Asia/Tokyo", "2026-06-01", ["DTSTART:19700101T000000"]],
    // The rule changed in 2007: each change by itself.
    [
      "America/New_York",
      "2006-06-01",
      [
        "DTSTART:20050403T020000",
        "DTSTART:20051030T020000",
        "DTSTART:20060402T020000",
        "DTSTART:20061029T020000",
        "DTSTART:20070311T020000",
        "DTSTART:20071104T020000",
      ],
    ],
  ];

  it.each([
    // The rules of 2007 for what's after them, the changes before one by one.
    [
      "America/New_York",
      "2006-06-01",
      "2009-06-01",
      [
        "DTSTART:20050403T020000",
        "DTSTART:20051030T020000",
        "DTSTART:20060402T020000",
        "DTSTART:20061029T020000",
        "DTSTART:20070311T020000",
        "DTSTART:20071104T020000",
        "DTSTART:20080309T020000",
        "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
        "DTSTART:20081102T020000",
        "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
      ],
    ],
    // On +0400 when the first is, for good on +0300 a year later.
    [
      "Europe/Moscow",
      "2013-06-01",
      "2026-06-01",
      ["DTSTART:19700101T000000", "DTSTART:20141026T020000"],
    ],
  ])(
    "gives %s from %s to %s its changes between",
    (zone, from, to, expected) => {
      expect(
        vtimezone(zone, Date.parse(from), Date.parse(to)).filter((line) =>
          /^(?:DTSTART|RRULE)/u.test(line)
        )
      ).toEqual(expected);
    }
  );

  for (const [zone, from, expected] of cases) {
    it(`gives ${zone} around ${from} its changes`, () => {
      expect(
        vtimezone(zone, Date.parse(from)).filter((line) =>
          /^(?:DTSTART|RRULE)/u.test(line)
        )
      ).toEqual(expected);
    });
  }
});
