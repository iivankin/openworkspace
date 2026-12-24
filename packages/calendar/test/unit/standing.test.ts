import { describe, expect, it } from "bun:test";

import { standingOf } from "../../worker/standing.ts";
import type { Message } from "../../worker/standing.ts";

const CAROL = "carol@partner.example";

const event = {
  organizer: { address: CAROL, name: null },
  status: "confirmed" as const,
};

/** A message from the organizer: SEQUENCE and when it came. */
const mail = (
  method: Message["method"],
  sequence: number,
  createdAt: number,
  fields: Partial<Message> = {}
) => ({
  method,
  sequence,
  createdAt,
  recurrenceId: 0,
  fromAddress: CAROL,
  verified: true,
  applied: false,
  ...fields,
});

const forged = { verified: false };
const other = { fromAddress: "mallory@partner.example" };
const asked = mail("REQUEST", 1, 10);
const off = mail("CANCEL", 1, 20);

describe("where a message stands", () => {
  it.each([
    ["an invitation alone", asked, [], "open"],
    ["cancelled since", asked, [off], "cancelled"],
    ["cancelled by a forged message", asked, [{ ...off, ...forged }], "open"],
    ["cancelled by someone else", asked, [{ ...off, ...other }], "open"],
    [
      "another occurrence cancelled",
      asked,
      [mail("CANCEL", 2, 20, { recurrenceId: 5 })],
      "open",
    ],
    [
      "one occurrence, its whole event cancelled",
      { ...asked, recurrenceId: 5 },
      [off],
      "cancelled",
    ],
    ["asked again since", asked, [mail("REQUEST", 2, 20)], "outdated"],
    ["sent again as it was", asked, [mail("REQUEST", 1, 20)], "open"],
    [
      "a newer one, sent for the organizer by a service",
      asked,
      [mail("REQUEST", 2, 20, other)],
      "outdated",
    ],
    [
      "cancelled, then asked again at the same version",
      asked,
      [off, mail("REQUEST", 1, 30)],
      "outdated",
    ],
    ["the one asked again", mail("REQUEST", 1, 30), [asked, off], "open"],
    [
      "asked again, then cancelled",
      asked,
      [mail("REQUEST", 2, 20), mail("CANCEL", 3, 30)],
      "cancelled",
    ],
    ["a cancellation", off, [asked], "cancelled"],
    [
      "a cancellation, asked again since",
      off,
      [asked, mail("REQUEST", 1, 30)],
      "outdated",
    ],
    ["a forged cancellation", { ...off, ...forged }, [asked], "unverified"],
    [
      "someone else's cancellation",
      { ...off, ...other },
      [asked],
      "unverified",
    ],
    [
      "an answer that counted, the event changed since",
      mail("REPLY", 1, 20, { applied: true }),
      [mail("REQUEST", 2, 30)],
      "open",
    ],
    [
      "an answer to an older version, or not from a guest",
      mail("REPLY", 0, 20),
      [],
      "outdated",
    ],
    ["a forged answer", mail("REPLY", 1, 20, forged), [], "unverified"],
  ] as const)("%s", (_, message, others, expected) => {
    expect<string>(standingOf(message, event, others, null)).toBe(expected);
  });

  it.each([
    ["the version it was cancelled at", 1, "cancelled"],
    ["a newer one", 2, "open"],
  ] as const)(
    "with the event cancelled on the calendar: %s",
    (_, sequence, expected) => {
      expect<string>(
        standingOf(mail("REQUEST", sequence, 10), event, [], {
          organizer: { address: CAROL, name: null, mailboxId: null },
          status: "cancelled",
          sequence: 1,
        })
      ).toBe(expected);
    }
  );
});
