import { expect, test } from "bun:test";

import { back, follow, playApp } from "@open-workspace/core/testing/play/app";
import { sam } from "@open-workspace/core/testing/play/demo";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { Router } from "effect/ui";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import {
  failure,
  FakeMail,
  finder,
  finderScope,
  hold,
  mailApi,
  personal,
  searchMail,
  support,
} from "./mail.fixture.ts";
import type { SentRequest } from "./mail.fixture.ts";

const { role } = HtmlLocator;
const { inside, text } = Locator;

const inboxUrl = `/mail/${personal}`;
const list = role("region", { name: "Conversation list" });

const OFFSITE = "Venue shortlist for the offsite";

const row = (subject: string) =>
  inside(list, role("button", { name: new RegExp(`^Open ${subject}`, "u") }));

const folderLink = (name: string) =>
  inside(
    role("navigation", { name: "Folders" }),
    role("link", { name: new RegExp(`^${name}`, "u") })
  );

const listRead = (sent: SentRequest) =>
  sent.method === "GET" && sent.path === "/api/mail/conversations";

const param = (sent: SentRequest, name: string) =>
  new URLSearchParams(sent.search).get(name);

function setup() {
  const mail = new FakeMail();
  const api = mailApi(sam, mail.fakes());

  return { mail, api };
}

test("switching folders keeps the list on screen until the next one arrives", () => {
  const { api } = setup();

  return playApp({ url: inboxUrl, api }, (play, browser) =>
    Effect.gen(function* () {
      // Mail received, so not in Sent.
      const inboxRow = inside(list, text(OFFSITE));
      yield* play.expect(row(OFFSITE)).toExist();

      const sent = hold(
        api,
        (request) => listRead(request) && param(request, "folder") === "sent"
      );

      yield* follow(play, folderLink("Sent"));
      expect(browser.path()).toBe(`${inboxUrl}/sent`);

      // Well past the placeholder delay: Inbox's rows stay, marked busy, with
      // no skeleton and no "Loading…" in their place.
      yield* TestClock.adjust("600 millis");
      yield* play.expect(inboxRow).toExist();
      yield* play
        .expect(inside(list, Locator.attr("aria-busy", "true")))
        .toExist();
      // Not Sent's to open or select.
      yield* play.expect(row(OFFSITE)).toBeAbsent();
      yield* play
        .expect(role("button", { name: `Select ${OFFSITE}` }))
        .toBeAbsent();
      yield* play
        .expect(role("list", { name: "Loading conversations" }))
        .toBeAbsent();
      yield* play.expect(inside(list, text("Loading…"))).toBeAbsent();

      yield* sent.release;
      yield* play.expect(inboxRow).toBeAbsent();
      yield* play
        .expect(role("list", { name: "Sent conversations" }))
        .toExist();
      yield* play
        .expect(inside(list, Locator.attr("aria-busy", "true")))
        .toBeAbsent();
    })
  );
});

test("switching mailboxes prefetches the unfiltered destination list once", () => {
  const { api } = setup();

  const supportInbox = () =>
    api.sent
      .filter(
        (sent) =>
          listRead(sent) &&
          param(sent, "mailboxId") === support &&
          param(sent, "folder") === "inbox"
      )
      .map((sent) => [param(sent, "search"), param(sent, "unreadOnly")]);

  return playApp({ url: `${inboxUrl}?q=meetup`, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: "Unread" }));
      expect(
        api.sent.some(
          (sent) =>
            listRead(sent) &&
            param(sent, "unreadOnly") === "true" &&
            param(sent, "search") === "meetup"
        )
      ).toBe(true);

      const target = inside(
        role("navigation", { name: "Mailboxes" }),
        role("link", { name: /^Customer care/u })
      );

      yield* play.fire(target, "pointerenter");
      expect(supportInbox()).toEqual([[null, null]]);
      yield* follow(play, target);
      expect(browser.path()).toBe(`/mail/${support}`);
      yield* play.expect(row("Can we use our own sending domain?")).toExist();
      expect(supportInbox()).toEqual([[null, null]]);
    })
  );
});

for (const path of [
  "/api/mail/mailboxes",
  `/api/mail/mailboxes/${personal}/folders`,
]) {
  test(`Inbox survives a failed refresh of ${path} and closes on denied access`, () => {
    const { api } = setup();

    let status = 503;

    const failing = (sent: SentRequest) =>
      sent.path === path
        ? failure(
            status,
            status === 503 ? "UNAVAILABLE" : "FORBIDDEN",
            "Mailbox request failed"
          )
        : undefined;

    const failures = () => api.sent.filter((sent) => sent.path === path).length;

    // Returning to a stale Inbox refreshes the mailbox list and folders.
    const returnToTab = Effect.gen(function* () {
      yield* TestClock.adjust("10 minutes");
      yield* TestHost.setVisible(false);
      yield* TestHost.setVisible(true);
      yield* TestHost.settle;
    });

    return playApp({ url: inboxUrl, api }, (play) =>
      Effect.gen(function* () {
        const message = row(OFFSITE);
        yield* play.expect(message).toExist();
        const stop = api.intercept(failing);
        const before = failures();

        yield* returnToTab;
        expect(failures()).toBeGreaterThan(before);
        yield* play.expect(message).toExist();

        status = 403;
        yield* returnToTab;
        yield* play.expect(text("Mailbox request failed")).toExist();
        yield* play.expect(message).toBeAbsent();
        stop();
        yield* play.click(role("button", { name: "Retry" }));
        yield* play.expect(message).toExist();
      })
    );
  });
}

test("the finder's Mail scope opens the folder's results, which the chip clears", () => {
  const { api } = setup();

  // The one conversation that says "three decisions".
  const hit = row("The craft behind fast software");
  const chip = text("Results for “three decisions”");
  const results = `${inboxUrl}?q=three+decisions`;

  return playApp({ url: inboxUrl, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.expect(row(OFFSITE)).toExist();
      yield* searchMail(play, "three decisions");
      expect(browser.history.current().url).toBe(results);
      yield* play.expect(chip).toExist();
      yield* play.expect(row(OFFSITE)).toBeAbsent();
      yield* play.expect(hit).toExist();

      // Back is the folder before the search; Forward and a reload, the results.
      yield* back;
      yield* play.expect(chip).toBeAbsent();
      yield* play.expect(row(OFFSITE)).toExist();
      const router = yield* Router.Router;
      yield* router.forward;
      yield* TestHost.settle;
      yield* play.expect(chip).toExist();
      yield* play.expect(row(OFFSITE)).toBeAbsent();

      // The chip's × shows the folder again, in an entry of its own.
      yield* play.click(role("button", { name: "Clear search" }));
      expect(browser.history.current().url).toBe(inboxUrl);
      yield* play.expect(chip).toBeAbsent();
      yield* play.expect(row(OFFSITE)).toExist();
      yield* back;
      yield* play.expect(chip).toExist();

      const reloaded = yield* browser.reload();
      yield* reloaded.expect(chip).toExist();
      yield* reloaded.expect(hit).toExist();
    })
  );
});

test("the finder searches the open folder, and its scopes pick what it shows", () => {
  const { api } = setup();
  const sent = `${inboxUrl}/sent`;

  return playApp({ url: sent, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.expect(role("heading", { name: "Sent" })).toExist();
      yield* play.press("/");
      yield* play.type(finder, "kate");
      // The mail rows wait for a pause in typing.
      yield* TestClock.adjust("200 millis");

      const person = role("option", { name: /Kate Morgan\s*kate@/u });
      const all = role("option", { name: /^Show all mail results/u });
      yield* play.expect(person).toExist();
      yield* play.expect(all).toHaveAccessibleName(/“kate” in Sent/u);
      expect(
        api.sent.some(
          (request) =>
            listRead(request) &&
            param(request, "folder") === "sent" &&
            param(request, "search") === "kate"
        )
      ).toBe(true);

      yield* play.expect(person).toHaveAttribute("data-highlighted", "");
      yield* play.click(finderScope("People"));
      yield* play.expect(person).toHaveAttribute("data-highlighted", "");
      yield* play.expect(all).toBeAbsent();
      yield* play.click(finderScope("Mail"));
      yield* play.expect(person).toBeAbsent();
      yield* play.expect(all).toHaveAttribute("data-highlighted", "");

      // Back in Everything, the highlighted row stays; Enter opens it.
      yield* play.click(finderScope("Everything"));
      yield* play.expect(person).toExist();
      yield* play.expect(all).toHaveAttribute("data-highlighted", "");
      yield* play.keydown(finder, "Enter");
      expect(browser.history.current().url).toBe(`${sent}?q=kate`);
      yield* play.expect(text("Results for “kate”")).toExist();
    })
  );
});

test("a conversation that couldn't be opened opens on another try", () => {
  const { api } = setup();

  const down = api.intercept((sent) =>
    sent.path === "/api/mail/conversations/conv_demo_offsite"
      ? failure(503, "UNAVAILABLE", "Mail is unavailable")
      : undefined
  );

  return playApp({ url: `${inboxUrl}/inbox/conv_demo_offsite`, api }, (play) =>
    Effect.gen(function* () {
      const refused = text("Couldn't open this conversation");
      yield* play.expect(refused).toExist();

      down();
      yield* play.click(role("button", { name: "Try again" }));
      yield* play.expect(refused).toBeAbsent();
      yield* play.expect(role("heading", { name: OFFSITE })).toExist();
    })
  );
});
