/**
 * Moving around Mail: paths, folders and their order, mailbox switches and
 * Back. Scroll positions, what is in view and the kit dialogs' Escape stay
 * in Playwright.
 */
import { expect, test } from "bun:test";

import {
  back,
  follow,
  goto,
  playApp,
} from "@open-workspace/core/testing/play/app";
import type { AppPlay } from "@open-workspace/core/testing/play/app";
import { sam } from "@open-workspace/core/testing/play/demo";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import {
  conversation as fakeConversation,
  demoMailboxes,
  FakeMail,
  hold,
  mailApi,
  nth,
  personal,
  support,
} from "./mail.fixture.ts";

const { label, role } = HtmlLocator;
const { inside, text } = Locator;

const folders = role("navigation", { name: "Folders" });

const folderLink = (name: string) =>
  inside(folders, role("link", { name: new RegExp(`^${name}`, "u") }));

const mailboxLink = (name: string) =>
  inside(
    role("navigation", { name: "Mailboxes" }),
    role("link", { name: new RegExp(`^${name}`, "u") })
  );

function setup() {
  const mail = new FakeMail();
  const api = mailApi(sam, mail.fakes());

  return { mail, api };
}

/** The folder links' names, in order. */
const folderNames = (play: AppPlay) =>
  Locator.all(play.root.container, inside(folders, role("link"))).map(
    (link) => link.attrs["aria-label"] ?? Locator.textOf(link).trim()
  );

test("opens mailboxes, folders and conversations from their paths", () => {
  const { api } = setup();

  return playApp(
    { url: `/mail/${personal}/Pitch%20Decks/conv_demo_vertex`, api },
    (play, browser) =>
      Effect.gen(function* () {
        // A folder id with a space, and a conversation in it.
        yield* play
          .expect(
            inside(
              role("region", { name: "Conversation" }),
              role("heading", { name: "interaction details" })
            )
          )
          .toExist();
        expect(browser.history.current().url).toBe(
          `/mail/${personal}/Pitch%20Decks/conv_demo_vertex`
        );

        // The Inbox has no folder segment; an unknown folder falls back to it,
        // with the conversation open: its folder may just have been deleted.
        yield* goto(`/mail/${personal}/inbox`);
        expect(browser.path()).toBe(`/mail/${personal}`);
        yield* goto(`/mail/${personal}/no-such-folder/conv_demo_vertex`);
        expect(browser.path()).toBe(`/mail/${personal}/inbox/conv_demo_vertex`);
        yield* play
          .expect(nth(role("heading", { name: "Inbox" }), 0))
          .toExist();

        yield* goto(`/mail/${support}/sent`);
        yield* play.expect(nth(role("heading", { name: "Sent" }), 0)).toExist();
        expect(browser.path()).toBe(`/mail/${support}/sent`);
      })
  );
});

test("a custom folder moves among the system folders", () => {
  const { api } = setup();

  const before = [
    "Inbox",
    "Sent",
    "Drafts",
    "Archive",
    "Spam",
    "Trash",
    "Product",
    "Pitch Decks",
  ];

  const after = [
    "Inbox",
    "Sent",
    "Drafts",
    "Archive",
    "Spam",
    "Product",
    "Trash",
    "Pitch Decks",
  ];

  const matches = (names: string[], expected: string[]) => {
    expect(names).toHaveLength(expected.length);

    for (const [index, name] of expected.entries()) {
      expect(names[index]).toStartWith(name);
    }
  };

  return playApp({ url: `/mail/${personal}`, api }, (play, browser) =>
    Effect.gen(function* () {
      // The folder links list every folder in one order.
      yield* play.expect(folderLink("Pitch Decks")).toExist();
      matches(folderNames(play), before);

      yield* play.click(role("button", { name: "Manage folders" }));
      const settings = role("dialog", { name: "Folders" });

      const button = (name: string) =>
        inside(settings, role("button", { name }));

      // Inbox stays first and out of the list; system folders move but
      // can't be renamed or deleted.
      yield* play.expect(button("Move Inbox up")).toBeAbsent();
      yield* play.expect(button("Rename Trash")).toBeAbsent();
      yield* play.expect(button("Delete Trash")).toBeAbsent();
      yield* play.expect(button("Move Sent up")).toBeDisabled();

      // Product goes above Trash; focus stays on the arrow.
      const up = button("Move Product up");
      yield* play.focus(up);
      yield* play.click(up);
      yield* play.expect(up).toBeFocused();
      expect(
        api.bodies("PUT", `/api/mail/mailboxes/${personal}/folders/order`)
      ).toHaveLength(1);
      // (Escape is the kit dialog's own document listener, which TestHost doesn't run.)
      yield* play.click(inside(settings, role("button", { name: "Close" })));
      yield* play.expect(settings).toBeAbsent();
      matches(folderNames(play), after);

      // The order is the mailbox's, so it holds after a reload.
      const reloaded = yield* browser.reload();
      yield* reloaded.expect(folderLink("Pitch Decks")).toExist();
      matches(folderNames(reloaded), after);
    })
  );
});

test("a slow mailbox switch respects a later folder click", () => {
  const { api } = setup();
  const personalSent = `/mail/${personal}/sent`;

  return playApp({ url: `/mail/${personal}`, api }, (play, browser) =>
    Effect.gen(function* () {
      const supportFolders = hold(
        api,
        (sent) => sent.path === `/api/mail/mailboxes/${support}/folders`
      );

      // A shared mailbox shows the emoji Administration gave it.
      yield* play
        .expect(inside(mailboxLink("Customer care"), text("🛟")))
        .toExist();
      yield* follow(play, mailboxLink("Customer care"));
      expect(browser.path()).toBe(`/mail/${support}`);

      // While its folders load, a later pick wins: the personal mailbox's Sent.
      yield* follow(play, mailboxLink("Sam Brooks"));
      yield* follow(play, folderLink("Sent"));
      expect(browser.path()).toBe(personalSent);
      yield* supportFolders.release;
      yield* play.expect(nth(role("heading", { name: "Sent" }), 0)).toExist();
      expect(browser.path()).toBe(personalSent);
    })
  );
});

test("phones go back to the list, and Back opens the conversation again", () => {
  const { api } = setup();
  const inList = `/mail/${personal}`;
  const conversation = `/mail/${personal}/inbox/conv_demo_launch`;

  return playApp({ url: inList, api, phone: true }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.click(
        role("button", { name: /^Open The craft behind fast software/u })
      );
      expect(browser.path()).toBe(conversation);
      yield* play.click(role("button", { name: "Back to list" }));
      expect(browser.path()).toBe(inList);

      // Closing was a page of its own: the system Back gesture returns to the
      // conversation, and once more to the list it opened from.
      yield* back;
      expect(browser.path()).toBe(conversation);
      yield* back;
      expect(browser.path()).toBe(inList);
    })
  );
});

test("the Folders dialog is the URL's: Back closes it, a link opens it", () => {
  const api = mailApi(sam, new FakeMail().fakes());
  const dialog = role("dialog", { name: "Folders" });

  return playApp({ url: `/mail/${personal}`, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: "Manage folders" }));
      yield* play.expect(dialog).toExist();
      expect(browser.url()).toBe(`/mail/${personal}?organize=folders`);
      yield* back;
      yield* play.expect(dialog).toBeAbsent();
      expect(browser.url()).toBe(`/mail/${personal}`);

      yield* goto(`/mail/${personal}?organize=folders`);
      yield* play.expect(inside(dialog, label("New folder name"))).toExist();

      // Closed where it was opened by a link: the page takes its place.
      yield* play.click(inside(dialog, role("button", { name: "Close" })));
      expect(browser.url()).toBe(`/mail/${personal}`);

      // Closed where its button opened it, Back doesn't open it again.
      yield* follow(play, folderLink("Sent"));
      yield* play.click(role("button", { name: "Manage folders" }));
      yield* play.click(inside(dialog, role("button", { name: "Close" })));
      yield* play.expect(dialog).toBeAbsent();
      expect(browser.url()).toBe(`/mail/${personal}/sent`);
      yield* back;
      expect(browser.url()).toBe(`/mail/${personal}`);
      yield* play.expect(dialog).toBeAbsent();
    })
  );
});

test("only a shared mailbox says who viewed a message", () => {
  const { mail, api } = setup();

  const viewedBy = [
    { userId: sam.id, name: sam.name, readAt: "2026-12-01T10:00:00.000Z" },
  ];

  mail.conversations.push(
    fakeConversation({
      id: "conv_mine",
      subject: "Read at home",
      detail: { viewedBy },
    }),
    fakeConversation({
      id: "conv_ours",
      mailboxId: support,
      subject: "Read at the desk",
      detail: { viewedBy },
    })
  );

  return playApp({ url: `/mail/${personal}/inbox/conv_mine`, api }, (play) =>
    Effect.gen(function* () {
      const reader = role("region", { name: "Conversation" });

      yield* play
        .expect(inside(reader, role("heading", { name: "Read at home" })))
        .toExist();
      yield* play.expect(text(`Viewed by ${sam.name}`)).toHaveCount(0);

      yield* goto(`/mail/${support}/inbox/conv_ours`);
      yield* play
        .expect(inside(reader, text(`Viewed by ${sam.name}`)))
        .toExist();
    })
  );
});

test("a conversation being read stays when the mail behind it can't be refreshed", () => {
  const { api } = setup();
  const dropped = Promise.withResolvers<null>();

  // The first answers arrive; then the connection drops. The fake refuses the
  // realtime socket, which asks for the mailboxes again.
  api.intercept((sent) => {
    if (sent.method !== "GET" || sent.path !== "/api/mail/mailboxes") {
      return undefined;
    }

    const earlier = api.requests("GET", "/api/mail/mailboxes").length > 1;

    if (earlier) dropped.resolve(null);

    return earlier ? "network" : undefined;
  });

  return playApp(
    { url: `/mail/${personal}/inbox/conv_demo_launch`, api },
    (play) =>
      Effect.gen(function* () {
        yield* play
          .expect(role("heading", { name: "The craft behind fast software" }))
          .toExist();
        // The mailboxes are asked for again at the socket's own time, and refused.
        yield* Effect.promise(() => dropped.promise);
        yield* TestHost.settle;
        yield* play
          .expect(text("Pick a conversation to read it here."))
          .toBeAbsent();
      })
  );
});

test("Escape in a folder's new name gives up the name, not the dialog", () => {
  const { api } = setup();
  const dialog = role("dialog", { name: "Folders" });
  const rename = { name: "Rename Product" };

  return playApp({ url: `/mail/${personal}?organize=folders`, api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(inside(dialog, role("button", rename)));
      yield* play.keydown(inside(dialog, role("textbox", rename)), "Escape");
      yield* play.expect(role("textbox", rename)).toBeAbsent();
      yield* play.expect(inside(dialog, role("button", rename))).toBeFocused();
    })
  );
});

test("two mailboxes of one person go by their addresses, and a large count is cut short", () => {
  const mail = new FakeMail(
    Array.from({ length: 120 }, (_, index) =>
      fakeConversation({
        id: `conv_unread_${index}`,
        subject: `Unread ${index}`,
        unread: true,
      })
    ),
    demoMailboxes().flatMap((mailbox) =>
      mailbox.id === personal
        ? [
            mailbox,
            { ...mailbox, id: "mbx_second", address: "sales@demo.example" },
          ]
        : [mailbox]
    )
  );

  const api = mailApi(sam, mail.fakes());

  return playApp({ url: `/mail/${personal}`, api }, (play) =>
    Effect.gen(function* () {
      yield* play
        .expect(
          inside(mailboxLink("sam@demo.example, 120 unread"), text("99+"))
        )
        .toExist();
      yield* play.expect(mailboxLink("sales@demo.example")).toExist();
      yield* play.expect(mailboxLink("Customer care")).toExist();
    })
  );
});

test("a mailbox the person loses while reading it says why another one shows", () => {
  const { mail, api } = setup();

  const why = text("You no longer have access to that mailbox.");

  return playApp({ url: `/mail/${support}`, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.expect(mailboxLink("Customer care")).toExist();

      mail.mailboxes.splice(
        mail.mailboxes.findIndex((mailbox) => mailbox.id === support),
        1
      );

      // Until the mailboxes are asked for again.
      while (browser.path() !== `/mail/${personal}`) {
        yield* TestClock.adjust("5 seconds");
        yield* TestHost.settle;
      }

      yield* play.expect(why).toExist();
    })
  );
});
