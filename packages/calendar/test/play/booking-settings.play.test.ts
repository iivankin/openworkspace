/**
 * Booking pages in Settings: their form, and what the server refuses. The
 * Worker's rules (links, slots) are the stack tests'; these fake its answers.
 */
import { expect, test } from "bun:test";

import { playApp } from "@open-workspace/core/testing/play/app";
import { sam } from "@open-workspace/core/testing/play/demo";
import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import type { BookingType } from "../../shared/api.ts";
import { calendarApi, FakeCalendar } from "./calendar.fixture.ts";

const introCall: BookingType = {
  id: "bt_intro",
  url: "https://example.com/book/sam/intro",
  slug: "intro",
  title: "Intro call",
  description: "",
  location: "",
  duration: 30,
  interval: 30,
  bufferBefore: 0,
  bufferAfter: 0,
  notice: 0,
  horizon: 30,
  dailyCap: null,
  weekly: Array.from({ length: 7 }, () => [{ start: "09:00", end: "17:00" }]),
  overrides: {},
  timeZone: "UTC",
  calendarId: "cal_main",
  mailboxId: null,
  enabled: true,
};

const { role, label } = HtmlLocator;
const { inside, text } = Locator;

test("a booking page the server won't delete says why, in the dialog", () => {
  const calendar = new FakeCalendar();
  const api = calendarApi(sam, calendar.fakes());

  const refusal =
    "Guests have booked times on this page that haven't happened yet. Cancel or move them first, or turn the page off.";

  api.answer({
    booking: {
      types: () => ({
        ok: true,
        handle: "sam",
        base: "https://example.com/book",
        types: [introCall],
        teams: [],
      }),
      deleteType: () => ({
        ok: false,
        error: { code: "CONFLICT", message: refusal },
      }),
    },
  });

  return playApp({ url: "/settings/booking", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: "Delete Intro call" }));
      const dialog = role("alertdialog", { name: "Delete “Intro call”?" });
      yield* play.expect(dialog).toExist();
      yield* play.click(
        inside(dialog, role("button", { name: "Delete page" }))
      );
      yield* play.expect(inside(dialog, role("alert"))).toHaveText(refusal);
    })
  );
});

test("a page that emailed guests saves once the workspace has no mail", () => {
  const calendar = new FakeCalendar();
  const api = calendarApi(sam, calendar.fakes());
  const mailed = { ...introCall, mailboxId: "mbx_gone" };

  api.answer({
    booking: {
      types: () => ({
        ok: true,
        handle: "sam",
        base: "https://example.com/book",
        types: [mailed],
        teams: [],
      }),
      updateType: ({ payload }) => ({
        ok: true,
        type: { ...mailed, ...payload },
      }),
    },
  });

  return playApp({ url: "/settings/booking", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: "Edit Intro call" }));
      const dialog = role("dialog", { name: "Edit booking page" });
      yield* play.expect(dialog).toExist();
      yield* play.click(inside(dialog, role("button", { name: "Save" })));
      yield* play.expect(dialog).toBeAbsent();
      expect(
        api.bodies("PUT", "/api/calendar/booking-types/bt_intro")
      ).toMatchObject([{ mailboxId: null }]);
    })
  );
});

test("booking pages keep working after a refresh of them fails", () => {
  const calendar = new FakeCalendar();
  const api = calendarApi(sam, calendar.fakes());

  api.answer({
    booking: {
      types: () => ({
        ok: true,
        handle: "sam",
        base: "https://example.com/book",
        types: [introCall],
        teams: [],
      }),
      updateType: ({ payload }) => ({
        ok: true,
        type: { ...introCall, ...payload },
      }),
    },
  });

  return playApp({ url: "/settings/booking", api }, (play) =>
    Effect.gen(function* () {
      const toggle = role("switch", { name: /Intro call/u });

      const saved = () =>
        api.bodies("PUT", "/api/calendar/booking-types/bt_intro");

      yield* play.expect(toggle).toExist();

      // The connection drops right after a change is saved.
      api.intercept((sent) =>
        sent.method === "GET" && sent.path.startsWith("/api/calendar/")
          ? "network"
          : undefined
      );

      yield* play.click(toggle);
      yield* play.expect(toggle).toExist();
      yield* play.click(toggle);
      expect(saved()).toHaveLength(2);

      yield* play.click(role("button", { name: "Edit Intro call" }));
      yield* play
        .expect(role("dialog", { name: "Edit booking page" }))
        .toExist();
    })
  );
});

test("a booking page opened by its address starts from the page, and its hours' zone can change", () => {
  const calendar = new FakeCalendar();
  const api = calendarApi(sam, calendar.fakes());
  let stored = introCall;

  api.answer({
    booking: {
      types: () => ({
        ok: true,
        handle: "sam",
        base: "https://example.com/book",
        types: [stored],
        teams: [],
      }),
      updateType: ({ payload }) => {
        stored = { ...stored, ...payload };

        return { ok: true, type: stored };
      },
    },
  });

  return playApp(
    { url: "/settings/booking?dialog=type:bt_intro", api },
    (play) =>
      Effect.gen(function* () {
        const dialog = role("dialog", { name: "Edit booking page" });
        yield* play
          .expect(inside(dialog, label("Title")))
          .toHaveValue("Intro call");
        yield* play.click(
          inside(dialog, role("combobox", { name: "Time zone" }))
        );
        yield* play.click(role("option", { name: "Europe/Berlin" }));
        yield* play.click(inside(dialog, role("button", { name: "Save" })));
        yield* play.expect(dialog).toBeAbsent();
        // The calendar is in UTC: hours of another zone say so.
        yield* play.expect(text("(Europe/Berlin)")).toExist();
        expect(
          api.bodies("PUT", "/api/calendar/booking-types/bt_intro")
        ).toMatchObject([
          {
            title: "Intro call",
            timeZone: "Europe/Berlin",
            weekly: introCall.weekly,
          },
        ]);
      })
  );
});

test("a team's page in Settings is there to copy and open, not to change", () => {
  const calendar = new FakeCalendar();
  const api = calendarApi(sam, calendar.fakes());

  api.answer({
    booking: {
      types: () => ({
        ok: true,
        handle: "sam",
        base: "https://example.com/book",
        types: [introCall],
        teams: [
          {
            ...introCall,
            id: "bt_demo",
            slug: "demo",
            title: "Product demo",
            url: "https://example.com/book/customer-care/demo",
            hosting: "any",
            hostIds: null,
            team: "Customer care",
          },
        ],
      }),
    },
  });

  return playApp({ url: "/settings/booking", api }, (play) =>
    Effect.gen(function* () {
      const list = role("list", { name: "Your teams' pages" });
      yield* play.expect(inside(list, text("Customer care"))).toExist();
      yield* play
        .expect(
          inside(list, role("button", { name: "Copy link to Product demo" }))
        )
        .toExist();
      yield* play.expect(role("button", { name: "Edit Intro call" })).toExist();
      yield* play
        .expect(role("button", { name: "Edit Product demo" }))
        .toBeAbsent();
    })
  );
});
