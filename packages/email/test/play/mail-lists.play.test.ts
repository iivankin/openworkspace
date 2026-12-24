/**
 * Lists and the reader bar: Unread, bulk moves of loaded rows, Restore,
 * Next and Back, Empty Trash, a thread rejoined from Spam, and signing out.
 */
import { expect, test } from "bun:test";

import { back, follow, playApp } from "@open-workspace/core/testing/play/app";
import { sam } from "@open-workspace/core/testing/play/demo";
import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  conversation,
  demoConversations,
  FakeMail,
  mailApi,
  personal,
  support,
} from "./mail.fixture.ts";

const { role } = HtmlLocator;
const { inside, text } = Locator;

const inboxUrl = `/mail/${personal}`;
const LAUNCH = "The craft behind fast software";
const EDGEWORKS = "Your Workers architecture review";

const row = (subject: string) =>
  inside(
    role("region", { name: "Conversation list" }),
    role("button", { name: new RegExp(`^Open ${subject}`, "u") })
  );

const button = (name: string) => role("button", { name });

const folderLink = (name: string) =>
  inside(
    role("navigation", { name: "Folders" }),
    role("link", { name: new RegExp(`^${name}`, "u") })
  );

function setup(mail = new FakeMail()) {
  return { mail, api: mailApi(sam, mail.fakes()) };
}

test("restores an archived conversation to the inbox", () => {
  const { api } = setup();
  const subject = "Venue shortlist for the offsite";

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(row(subject));
      yield* play.click(button("Archive conversation"));
      yield* follow(play, folderLink("Archive"));
      yield* play.click(row(subject));
      yield* play.click(button("Move conversation to Inbox"));
      yield* follow(play, folderLink("Inbox"));
      yield* play.expect(row(subject)).toExist();
    })
  );
});

test("filters unread mail and applies bulk actions to loaded conversations", () => {
  const { api } = setup();
  const unread = button("Unread");
  const subjects = [LAUNCH, EDGEWORKS];

  return playApp({ url: inboxUrl, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.click(unread);
      expect(
        api.sent.some((sent) => sent.search.includes("unreadOnly=true"))
      ).toBe(true);
      yield* play.expect(unread).toHaveAttribute("aria-pressed", "true");
      // The filter is the URL's, a step of its own: Back undoes it.
      expect(browser.url()).toBe(`${inboxUrl}?unread=1`);
      yield* back;
      yield* play.expect(unread).toHaveAttribute("aria-pressed", "false");
      expect(browser.url()).toBe(inboxUrl);

      // Unread toggles back off.
      yield* play.click(unread);
      yield* play.expect(unread).toHaveAttribute("aria-pressed", "true");
      yield* play.click(unread);
      yield* play.expect(unread).toHaveAttribute("aria-pressed", "false");
      yield* play.expect(row(LAUNCH)).toExist();

      const loaded = Locator.all(
        play.root.container,
        role("button", { name: /^Open /u })
      ).length;

      expect(loaded).toBeGreaterThan(1);

      // Picking one shows the selection's bar, whose box selects every loaded row.
      yield* play.click(button(`Select ${LAUNCH}`));

      const selectAll = role("checkbox", {
        name: "Select loaded conversations",
      });

      yield* play.click(selectAll);
      yield* play.expect(text(`${loaded} selected`, { exact: true })).toExist();
      yield* play.click(selectAll);
      yield* play
        .expect(role("toolbar", { name: "Selected conversations" }))
        .toBeAbsent();

      for (const subject of subjects) {
        yield* play.click(button(`Select ${subject}`));
      }

      yield* play.expect(button("Move selected")).toBeDisabled(false);
      yield* play.click(button("Archive selected"));
      yield* play
        .expect(text("2 conversations archived", { exact: true }))
        .toExist();

      for (const subject of subjects) {
        yield* play.expect(row(subject)).toBeAbsent();
      }

      yield* follow(play, folderLink("Archive"));

      for (const subject of subjects) {
        yield* play.click(button(`Select ${subject}`));
      }

      yield* play.click(button("Move selected to Inbox"));
      yield* play
        .expect(text("2 conversations restored", { exact: true }))
        .toExist();
      yield* follow(play, folderLink("Inbox"));

      for (const subject of subjects) {
        yield* play.expect(row(subject)).toExist();
      }
    })
  );
});

test("a selection doesn't follow to another folder", () => {
  const { api } = setup();
  const selected = button("Move selected");

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(button(`Select ${LAUNCH}`));
      yield* play.expect(selected).toExist();
      yield* follow(play, folderLink("Archive"));
      yield* play.expect(selected).toBeAbsent();
      yield* follow(play, folderLink("Inbox"));
      yield* play.expect(selected).toBeAbsent();
    })
  );
});

test("Next takes the open conversation's place, and Back after closing reopens it", () => {
  const { api } = setup();

  return playApp({ url: inboxUrl, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.click(row(EDGEWORKS));
      expect(browser.path()).toBe(`${inboxUrl}/inbox/conv_demo_edgeworks`);

      yield* play.click(button("Next conversation"));
      const next = browser.path();
      expect(next).toStartWith(`${inboxUrl}/inbox/conv_`);
      expect(next).not.toContain("conv_demo_edgeworks");
      yield* play.click(button("Close reading pane"));
      expect(browser.path()).toBe(inboxUrl);

      // Back reopens the conversation Next went to, then the list: not the
      // first conversation.
      yield* back;
      expect(browser.path()).toBe(next);
      yield* back;
      expect(browser.path()).toBe(inboxUrl);
    })
  );
});

test("Back after emptying Trash doesn't open the deleted conversation", () => {
  const subject = "Emptied";

  const { api } = setup(
    new FakeMail([
      ...demoConversations(),
      conversation({
        id: "conv_emptied",
        subject,
        direction: "outgoing",
        from: { name: "Sam Brooks", address: "sam@demo.example" },
        to: ["empty-test@example.com"],
        state: "trash",
      }),
    ])
  );

  const trash = `${inboxUrl}/trash`;

  return playApp({ url: inboxUrl, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* follow(play, folderLink("Trash"));
      yield* play.click(row(subject));
      expect(browser.path()).toBe(`${trash}/conv_emptied`);

      yield* play.click(button("Empty Trash"));
      yield* play.click(
        inside(
          role("alertdialog", { name: "Empty Trash?" }),
          button("Empty Trash")
        )
      );
      expect(browser.path()).toBe(trash);

      // The list took the deleted conversation's entry.
      yield* back;
      expect(browser.path()).toBe(trash);
      yield* play.expect(text("Could not load this conversation")).toBeAbsent();
      yield* back;
      expect(browser.path()).toBe(inboxUrl);
    })
  );
});

test("moving split-off spam to the Inbox opens the thread it rejoined", () => {
  const customer = { name: "Alex Kim", address: "alex@customer.example" };

  const mail = new FakeMail([
    ...demoConversations(),
    conversation({
      id: "conv_demo_customer3",
      mailboxId: support,
      subject: "Shared inbox notifications",
      from: customer,
    }),
    // The customer's message, reported, left its thread for Spam.
    conversation({
      id: "conv_split",
      mailboxId: support,
      subject: "Re: Shared inbox notifications",
      from: customer,
      state: "spam",
    }),
  ]);

  const { api } = setup(mail);

  // Moved back, it rejoins the thread it came from.
  api.answer({
    conversations: {
      bulk: () => {
        mail.conversations.splice(
          mail.conversations.indexOf(mail.get("conv_split")),
          1
        );
        mail.get("conv_demo_customer3").replies.push({
          id: "msg_demo_10",
          body: "Re: Shared inbox notifications",
        });
        mail.touch();

        return {
          ok: true,
          updatedCount: 1,
          places: [
            {
              from: "conv_split",
              conversationId: "conv_demo_customer3",
              folder: "inbox",
              left: true,
            },
          ],
        };
      },
    },
  });

  return playApp(
    { url: `/mail/${support}/spam/conv_split`, api },
    (play, browser) =>
      Effect.gen(function* () {
        yield* play.click(button("Move to folder"));
        yield* play.click(role("menuitem", { name: "Inbox" }));
        expect(browser.path()).toBe(
          `/mail/${support}/inbox/conv_demo_customer3`
        );
        yield* play
          .expect(Locator.attr("data-message-id", "msg_demo_10"))
          .toExist();
      })
  );
});

for (const phone of [false, true]) {
  test(`signs out without leaving stale mailbox state${phone ? " (phone)" : ""}`, () => {
    const { api } = setup();
    // No apps besides mail: Home would hold only the account card and unread mail, so it isn't shown.
    api.answer({ account: { apps: () => ({ ok: true, apps: [] }) } });

    return playApp({ url: inboxUrl, api, phone }, (play) =>
      Effect.gen(function* () {
        yield* play.expect(role("heading", { name: "Inbox" })).toExist();

        // Sign out is in your account's settings: from the rail's photo, or
        // on a phone from the tab bar's Account, which takes Home's place.
        yield* follow(
          play,
          phone
            ? inside(
                role("navigation", { name: "Apps" }),
                role("link", { name: "Account" })
              )
            : role("link", { name: "Your account and settings" })
        );

        // A phone shows one settings page at a time: the account is on Settings itself.
        if (phone) yield* follow(play, role("link", { name: "Settings" }));
        yield* play.click(button("Sign out"));

        yield* play
          .expect(role("heading", { name: /^Sign in to /u }))
          .toExist();
        yield* play.expect(role("heading", { name: "Inbox" })).toBeAbsent();
      })
    );
  });
}
