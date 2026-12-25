/**
 * Mail actions show at once, before the server answers: each test holds the
 * request with `hold` and looks while it is held. The list beside the
 * reader is the desktop layout.
 */
import { expect, test } from "bun:test";

import { follow, goto, playApp } from "@open-workspace/core/testing/play/app";
import type { AppPlay } from "@open-workspace/core/testing/play/app";
import { sam } from "@open-workspace/core/testing/play/demo";
import { Effect, Option } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { WatchRead } from "../../app/mail/reader-mounts.ts";
import {
  bulkActionOf,
  bulkActions,
  conversation,
  demoConversations,
  failure,
  FakeMail,
  has,
  hold,
  mailApi,
  movesTo,
  personal,
  searchMail,
} from "./mail.fixture.ts";
import type { SentRequest } from "./mail.fixture.ts";

const { role } = HtmlLocator;
const { inside, text } = Locator;

const OFFSITE = "Venue shortlist for the offsite";
const LAUNCH = "The craft behind fast software";
const inboxUrl = `/mail/${personal}`;
const bulkPath = "/api/mail/conversations/bulk";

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

/** The message has been on screen long enough to count as read. */
const seen = (play: AppPlay, conversationId: string) => {
  const id = `msg_${conversationId}`;

  return play.mounted(WatchRead({ id }), id);
};

function setup(mail = new FakeMail()) {
  const api = mailApi(sam, mail.fakes());

  return { mail, api };
}

const inboxRead = (sent: SentRequest) =>
  sent.method === "GET" &&
  sent.path === "/api/mail/conversations" &&
  new URLSearchParams(sent.search).get("folder") === "inbox";

/** Opens `subject` from the Inbox and acts on it with `action`. */
const actOn = (play: AppPlay, subject: string, action: string) =>
  Effect.gen(function* () {
    yield* play.click(row(subject));
    yield* play.click(button(action));
    yield* play.expect(row(subject)).toBeAbsent();
  });

test("steps between unread conversations after the open one is read", () => {
  const { api } = setup();

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(button("Unread"));
      yield* play.click(row(OFFSITE));
      yield* seen(play, "conv_demo_offsite");
      // Read now, it leaves the unread list; the reader steps on from its place.
      yield* play.expect(row(OFFSITE)).toBeAbsent();
      yield* play.expect(button("Previous conversation")).toBeDisabled(false);
      yield* play.click(button("Next conversation"));
      yield* play
        .expect(role("heading", { name: "Your Workers architecture review" }))
        .toExist();
    })
  );
});

test("Undo on a spam report restores the selected conversation", () => {
  const { api } = setup();

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(button(`Select ${OFFSITE}`));
      yield* play.click(button("Report spam"));
      yield* play.expect(row(OFFSITE)).toBeAbsent();
      yield* play.click(button("Undo"));
      expect(
        api.requests("POST", "/api/mail/conversations/undo-spam")
      ).toHaveLength(1);
      yield* play.expect(row(OFFSITE)).toExist();
    })
  );
});

test("archive leaves the list at once with Undo, which brings it back", () => {
  const { api } = setup();

  return playApp({ url: inboxUrl, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.click(row(OFFSITE));

      const archive = hold(api, (sent) => movesTo(sent, "archive"));
      yield* play.click(button("Archive conversation"));

      // Before the server answers: the row is gone, the reader closed, and
      // the notice offers Undo.
      yield* play.expect(row(OFFSITE)).toBeAbsent();
      expect(browser.path()).toBe(inboxUrl);
      yield* play.expect(text("Conversation archived")).toExist();

      const undo = hold(api, (sent) => movesTo(sent, "active"));
      yield* archive.release;
      yield* play.click(button("Undo"));

      // Undo shows at once too, before its own answer.
      yield* play.expect(row(OFFSITE)).toExist();
      yield* undo.release;
      expect(api.sent.filter((sent) => movesTo(sent, "active"))).toHaveLength(
        1
      );
      yield* play.expect(row(OFFSITE)).toExist();
    })
  );
});

test("a failed archive puts the row back and says why", () => {
  const { api } = setup();

  return playApp({ url: inboxUrl, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.click(row(OFFSITE));

      // The archive fails, once it has been looked at.
      const archive = hold(
        api,
        (sent) => sent.path === bulkPath,
        () => failure(500, "INTERNAL_ERROR", "Archiving failed in a test")
      );

      yield* play.click(button("Archive conversation"));
      yield* play.expect(row(OFFSITE)).toBeAbsent();
      yield* archive.release;

      yield* play.expect(text("Archiving failed in a test")).toExist();
      yield* play.expect(row(OFFSITE)).toExist();
      // The reader opens it again: it never left.
      expect(browser.path()).toBe(`${inboxUrl}/inbox/conv_demo_offsite`);
    })
  );
});

test("Trash right after a delete shows the conversation, not an empty folder", () => {
  const subject = "Deleted at once";

  const mail = new FakeMail([
    ...demoConversations(),
    conversation({
      id: "conv_deleted",
      subject,
      direction: "outgoing",
      from: { name: "Sam Brooks", address: "sam@demo.example" },
      to: ["optimistic-test@example.com"],
      at: "2026-12-06T10:00:00.000Z",
    }),
  ]);

  const { api } = setup(mail);

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      // Trash seen once, as it was then: its list stays cached.
      yield* follow(play, folderLink("Trash"));
      yield* play.expect(text("Trash is empty")).toExist();
      yield* follow(play, folderLink("Sent"));
      yield* play.click(row(subject));

      // Neither the delete nor Trash's next read come back while it looks.
      const trash = hold(
        api,
        (sent) =>
          movesTo(sent, "trash") ||
          (sent.method === "GET" &&
            new URLSearchParams(sent.search).get("folder") === "trash")
      );

      yield* play.click(button("Move conversation to trash"));
      yield* play.expect(row(subject)).toBeAbsent();

      yield* follow(play, folderLink("Trash"));
      yield* play.expect(row(subject)).toExist();
      yield* play.expect(text("Trash is empty")).toBeAbsent();
      yield* trash.release;
      yield* play.expect(row(subject)).toExist();
    })
  );
});

test("opening an unread conversation reads it before the server answers", () => {
  const { mail, api } = setup();
  const subject = "Intro: design systems meetup in November";
  mail.get("conv_demo_meetup").unread = true;

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(button("Unread"));
      yield* play
        .expect(
          inside(
            has(
              role("listitem"),
              role("button", { name: new RegExp(`^Open ${subject}`, "u") })
            ),
            role("img", { name: /unread messages?$/u })
          )
        )
        .toExist();

      const read = hold(
        api,
        (sent) =>
          sent.method === "PATCH" &&
          /^\/api\/mail\/messages\/[^/]+\/read$/u.test(sent.path)
      );

      yield* play.click(row(subject));
      yield* seen(play, "conv_demo_meetup");
      expect(
        api.requests("PATCH", "/api/mail/messages/msg_conv_demo_meetup/read")
      ).toHaveLength(1);

      // Read while the report is still held: the row, and the bar's toggle.
      yield* play.expect(row(subject)).toBeAbsent();
      yield* play.expect(button("Mark conversation as unread")).toExist();
      yield* read.release;
    })
  );
});

test("focus goes back to the list after closing and after archiving", () => {
  const { api } = setup();

  return playApp({ url: inboxUrl, api }, (play, browser) =>
    Effect.gen(function* () {
      // Opened from its row, closed with the reader's button: the row it
      // was opened from has focus again.
      yield* play.focus(row(OFFSITE));
      yield* play.click(row(OFFSITE));
      expect(browser.path()).toBe(`${inboxUrl}/inbox/conv_demo_offsite`);
      yield* play.focus(button("Close reading pane"));
      yield* play.click(button("Close reading pane"));
      expect(browser.path()).toBe(inboxUrl);
      yield* play.expect(row(OFFSITE)).toBeFocused();

      // Archived, it leaves the list: the row after it takes focus.
      yield* play.click(row(OFFSITE));
      yield* play.focus(button("Archive conversation"));
      yield* play.click(button("Archive conversation"));
      yield* play.expect(row(OFFSITE)).toBeAbsent();
      yield* play.expect(row("Your Workers architecture review")).toBeFocused();
    })
  );
});

test("selecting loaded search results acts only on the matching conversations", () => {
  const { api } = setup();

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(row(OFFSITE)).toExist();

      // The list's search, not the finder's few rows.
      const search = hold(api, (sent) => {
        const query = new URLSearchParams(sent.search);

        return (
          query.get("search") === "three decisions" &&
          query.get("limit") !== "5"
        );
      });

      yield* searchMail(play, "three decisions");

      // While the search loads, the rows on screen are the Inbox's: none can
      // be picked.
      yield* play.expect(button(`Select ${OFFSITE}`)).toBeAbsent();
      yield* search.release;

      yield* play.click(button(`Select ${LAUNCH}`));
      yield* play.click(button("Mark selected as read"));
      expect(bulkActions(api)).toEqual([
        { type: "read", isRead: true, conversationIds: ["conv_demo_launch"] },
      ]);
    })
  );
});

test("a selected conversation that left the list is neither counted nor acted on", () => {
  const { api } = setup();

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(row(OFFSITE));
      yield* play.click(button(`Select ${OFFSITE}`));
      yield* play.click(button(`Select ${LAUNCH}`));
      yield* play.expect(text("2 selected")).toExist();

      yield* play.click(button("Archive conversation"));
      yield* play.expect(text("1 selected")).toExist();
      yield* play.click(button("Mark selected as read"));
      expect(bulkActions(api).at(-1)).toEqual({
        type: "read",
        isRead: true,
        conversationIds: ["conv_demo_launch"],
      });
    })
  );
});

test("a bulk action that fails brings its rows and their selection back", () => {
  const { api } = setup();

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(button(`Select ${OFFSITE}`));
      yield* play.click(button(`Select ${LAUNCH}`));

      const archive = hold(
        api,
        (sent) => movesTo(sent, "archive"),
        () => failure(500, "INTERNAL_ERROR", "Something went wrong")
      );

      yield* play.click(button("Archive selected"));
      yield* play.expect(row(OFFSITE)).toBeAbsent();
      yield* play.expect(button("Archive selected")).toBeAbsent();

      yield* archive.release;
      yield* play.expect(text("Something went wrong")).toExist();

      for (const subject of [OFFSITE, LAUNCH]) {
        yield* play
          .expect(button(`Select ${subject}`))
          .toHaveAttribute("aria-pressed", "true");
      }

      // Again fails the same way: the selection isn't lost the second time.
      yield* play.click(button("Archive selected"));
      yield* play.expect(button("Archive selected")).toExist();
    })
  );
});

test("an archived conversation stays away when the list can't refresh, and Undo brings it back", () => {
  const { api } = setup();

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(row(OFFSITE)).toExist();

      const refused = api.intercept((sent) =>
        inboxRead(sent)
          ? failure(503, "UNAVAILABLE", "Mail is unavailable")
          : undefined
      );

      yield* play.click(button(`Select ${OFFSITE}`));
      yield* play.click(button("Archive selected"));

      // The refresh after it failed: the list offers another try.
      yield* play.expect(button("Retry refresh")).toExist();
      yield* play.expect(row(OFFSITE)).toBeAbsent();
      yield* play.expect(row(LAUNCH)).toExist();

      yield* play.click(button("Undo"));
      yield* play.expect(button("Retry refresh")).toExist();
      yield* play.expect(row(OFFSITE)).toExist();

      refused();
      yield* play.click(button("Retry refresh"));
      yield* play.expect(row(OFFSITE)).toExist();
      yield* play.expect(button("Retry refresh")).toBeAbsent();
    })
  );
});

test("Undo from Inbox and Archive restores the original custom folder", () => {
  const { mail, api } = setup();
  const old = mail.addFolder(personal, "Old orders");
  mail.addFolder(personal, "New orders");
  mail.get("conv_demo_offsite").folderId = old;

  const undone = () =>
    bulkActions(api).filter(
      (action) => action.type === "update" && action.undo === true
    );

  return playApp({ url: inboxUrl, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.click(button(`Select ${OFFSITE}`));
      yield* play.click(button("Move selected"));
      yield* play
        .expect(role("menuitem", { name: "Old orders" }))
        .toHaveAttribute("aria-disabled", "true");
      yield* play.click(button("Move selected"));
      yield* play.click(button(`Select ${LAUNCH}`));
      yield* play.click(button("Move selected"));
      yield* play.click(role("menuitem", { name: "Inbox" }));

      // The other selected thread was already in the Inbox.
      expect(
        bulkActions(api).filter(
          (action) => action.type === "update" && action.undo !== true
        )
      ).toMatchObject([{ conversationIds: ["conv_demo_offsite"] }]);
      yield* play.click(button("Undo"));
      expect(undone()).toHaveLength(1);
      expect(mail.get("conv_demo_offsite")).toMatchObject({
        state: "active",
        folderId: old,
      });

      // Archived from its folder, then moved to another and undone.
      mail.move(["conv_demo_offsite"], { mailboxState: "archive" });
      yield* goto(`${inboxUrl}/archive/conv_demo_offsite`);
      expect(browser.path()).toBe(`${inboxUrl}/archive/conv_demo_offsite`);
      yield* play.click(button("Move to folder"));
      yield* play.click(role("menuitem", { name: "New orders" }));
      yield* play.expect(text("Filed in New orders")).toExist();
      yield* play.click(button("Undo"));
      expect(undone()).toHaveLength(2);
      expect(mail.get("conv_demo_offsite")).toMatchObject({
        state: "archive",
        folderId: old,
      });
    })
  );
});

test("Sent offers Restore for archived mail and restores only that part of a selection", () => {
  const other = "Active sent thread";

  const mail = new FakeMail([
    ...demoConversations(),
    conversation({
      id: "conv_active_sent",
      subject: other,
      direction: "outgoing",
      from: { name: "Sam Brooks", address: "sam@demo.example" },
      to: ["recipient@example.test"],
      at: "2026-12-06T10:00:00.000Z",
    }),
  ]);

  const { api } = setup(mail);

  return playApp({ url: `${inboxUrl}/sent`, api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(button(`Select ${LAUNCH}`));
      yield* play.click(button("Archive selected"));
      expect(mail.get("conv_demo_launch").state).toBe("archive");

      yield* play.click(button(`Select ${LAUNCH}`));
      yield* play.expect(button("Move selected to Inbox")).toBeDisabled(false);
      yield* play.expect(button("Archive selected")).toBeAbsent();
      yield* play.click(button(`Select ${other}`));
      yield* play.expect(button("Archive selected")).toBeDisabled(false);
      yield* play.click(button("Move selected to Inbox"));
      expect(
        api.sent.filter((sent) => movesTo(sent, "active")).map(bulkActionOf)
      ).toMatchObject([Option.some({ conversationIds: ["conv_demo_launch"] })]);
      expect(mail.get("conv_demo_launch").state).toBe("active");
    })
  );
});

/** Coming back to a tab left for a while: the list reads its folder again. */
const returnToTab = Effect.gen(function* () {
  yield* TestClock.adjust("10 minutes");
  yield* TestHost.setVisible(false);
  yield* TestHost.setVisible(true);
  yield* TestHost.settle;
});

test("a failed Inbox refresh keeps its rows and retries in place", () => {
  const { api } = setup();
  const message = row(LAUNCH);

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(message).toExist();

      const unavailable = api.intercept((sent) =>
        sent.path === "/api/mail/conversations"
          ? failure(503, "UNAVAILABLE", "Service temporarily unavailable")
          : undefined
      );

      yield* returnToTab;
      const retry = button("Retry refresh");
      yield* play.expect(retry).toExist();
      yield* play.expect(message).toExist();
      unavailable();
      yield* play.click(retry);
      yield* play.expect(retry).toBeAbsent();
      yield* play.expect(message).toExist();

      api.intercept((sent) =>
        sent.path === "/api/mail/conversations"
          ? failure(403, "FORBIDDEN", "Mailbox access denied")
          : undefined
      );
      yield* returnToTab;
      yield* play.expect(text("Could not load conversations")).toExist();
      yield* play.expect(message).toBeAbsent();
    })
  );
});

test("Undo of the first of two quick moves brings back only that one", () => {
  const { mail, api } = setup();

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      const archive = hold(api, (sent) => movesTo(sent, "archive"));
      const trash = hold(api, (sent) => movesTo(sent, "trash"));

      yield* actOn(play, OFFSITE, "Archive conversation");
      yield* actOn(play, LAUNCH, "Move conversation to trash");

      // Each change keeps its own notice, with its own Undo.
      yield* play.click(
        inside(
          has(role("status"), text("Conversation archived")),
          button("Undo")
        )
      );

      // Undo waits for the archive's answer; the trash is still in flight.
      yield* archive.release;
      expect(mail.get("conv_demo_offsite").state).toBe("active");
      yield* play.expect(row(OFFSITE)).toExist();
      yield* play.expect(row(LAUNCH)).toBeAbsent();

      yield* trash.release;
      expect(mail.get("conv_demo_launch").state).toBe("trash");
      yield* returnToTab;
      yield* play.expect(row(OFFSITE)).toExist();
      yield* play.expect(row(LAUNCH)).toBeAbsent();
    })
  );
});

/** A bulk move into `state` that fails once released. */
const holdFailing = (api: ReturnType<typeof setup>["api"], state: "archive") =>
  hold(
    api,
    (sent) => movesTo(sent, state),
    () => failure(500, "INTERNAL_ERROR", `Moving to ${state} failed`)
  );

test("a move that fails while a later one is in flight keeps the later one", () => {
  const { api } = setup();

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      const archive = holdFailing(api, "archive");
      const trash = hold(api, (sent) => movesTo(sent, "trash"));

      yield* actOn(play, OFFSITE, "Archive conversation");
      yield* actOn(play, LAUNCH, "Move conversation to trash");

      yield* archive.release;
      yield* play.expect(text("Moving to archive failed")).toExist();
      yield* play.expect(row(LAUNCH)).toBeAbsent();

      yield* trash.release;
      yield* play.expect(row(OFFSITE)).toExist();
      yield* play.expect(row(LAUNCH)).toBeAbsent();
    })
  );
});

test("a move that fails after a later one succeeded does not bring that one back", () => {
  const { api } = setup();

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      const archive = holdFailing(api, "archive");
      const trash = hold(api, (sent) => movesTo(sent, "trash"));

      yield* actOn(play, OFFSITE, "Archive conversation");
      yield* actOn(play, LAUNCH, "Move conversation to trash");
      yield* trash.release;

      // The Inbox read after the failure is held: what shows meanwhile is the
      // cache's own doing.
      const reads = api.sent.filter(inboxRead).length;
      const refresh = hold(api, inboxRead);
      yield* archive.release;
      yield* play.expect(text("Moving to archive failed")).toExist();
      expect(api.sent.filter(inboxRead).length).toBeGreaterThan(reads);
      yield* play.expect(row(LAUNCH)).toBeAbsent();

      yield* refresh.release;
      yield* play.expect(row(OFFSITE)).toExist();
      yield* play.expect(row(LAUNCH)).toBeAbsent();
    })
  );
});

// The box at the end of a conversation answers what can be answered: your
// own sent mail is followed up, and mail whose sending wasn't confirmed has
// no reply (the server offers none).
for (const [name, actions, box] of [
  [
    "followed up",
    [
      {
        mode: "continue",
        label: "Continue",
        to: ["lena@acme.example"],
        cc: [],
      },
    ],
    "Follow up",
  ],
  ["not answered while unconfirmed", [], null],
] as const) {
  test(`sent mail is ${name} from the end of the conversation`, () => {
    const { api } = setup(
      new FakeMail([
        conversation({
          id: "conv_sent_note",
          subject: "Sent note",
          direction: "outgoing",
          from: { name: "Sam Brooks", address: "sam@demo.example" },
          to: ["lena@acme.example"],
          detail: {
            replyPlan: {
              defaultMode: "continue",
              isGroup: false,
              participants: ["lena@acme.example"],
              actions,
            },
          },
        }),
      ])
    );

    return playApp(
      { url: `/mail/${personal}/sent/conv_sent_note`, api },
      (play) =>
        Effect.gen(function* () {
          yield* play.expect(role("heading", { name: "Sent note" })).toExist();
          yield* play.expect(button("Reply")).toBeAbsent();

          if (box === null) {
            yield* play.expect(button("Follow up")).toBeAbsent();
          } else {
            yield* play.expect(button(box)).toExist();
          }
        })
    );
  });
}

for (const [state, action, confirmed] of [
  ["failed", "Retry", false],
  ["unconfirmed", "Send again", true],
] as const) {
  test(`a sent message that is ${state} goes again from the reader`, () => {
    const { api } = setup(
      new FakeMail([
        conversation({
          id: "conv_stuck",
          subject: "Stuck note",
          direction: "outgoing",
          from: { name: "Sam Brooks", address: "sam@demo.example" },
          to: ["lena@acme.example"],
          detail: {
            transportState: state,
            transportError:
              state === "failed" ? "The sender's domain is not set up" : null,
          },
        }),
      ])
    );

    const sendAgain = "/api/mail/messages/msg_conv_stuck/send-again";

    return playApp({ url: `/mail/${personal}/sent/conv_stuck`, api }, (play) =>
      Effect.gen(function* () {
        yield* play
          .expect(
            text(
              state === "failed"
                ? "The sender's domain is not set up"
                : "Submission was not confirmed. Sending again may deliver a duplicate."
            )
          )
          .toExist();
        yield* play.click(button(action));

        // Its first send may have gone: it asks before sending it twice.
        if (confirmed) {
          const dialog = role("alertdialog", {
            name: "Send this message again?",
          });

          yield* play.expect(dialog).toExist();
          yield* play.click(inside(dialog, button("Send again")));
        }

        expect(api.requests("POST", sendAgain)).toHaveLength(1);
        yield* play.expect(text("Message sent")).toExist();
        yield* play.expect(button(action)).toBeAbsent();
      })
    );
  });
}

test("the conversation marks where people joined and left", () => {
  const plan = (...participants: string[]) => ({
    replyPlan: {
      defaultMode: "reply-all",
      isGroup: true,
      participants,
      actions: [],
    },
  });

  const { api } = setup(
    new FakeMail([
      conversation({
        id: "conv_audience",
        subject: "Offsite dates",
        detail: plan("lena@acme.example", "sam@demo.example"),
        replies: [
          {
            id: "msg_audience_2",
            body: "Adding Ana.",
            detail: plan(
              "lena@acme.example",
              "sam@demo.example",
              "ana@acme.example"
            ),
          },
          {
            id: "msg_audience_3",
            body: "Same people.",
            detail: plan(
              "lena@acme.example",
              "sam@demo.example",
              "ana@acme.example"
            ),
          },
          {
            id: "msg_audience_4",
            body: "Lena dropped off.",
            detail: plan("sam@demo.example", "ana@acme.example"),
          },
          {
            id: "msg_audience_5",
            body: "Ben in for Ana.",
            detail: plan("sam@demo.example", "ben@acme.example"),
          },
        ],
      }),
    ])
  );

  return playApp({ url: `${inboxUrl}/inbox/conv_audience`, api }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(role("heading", { name: "Offsite dates" })).toExist();
      yield* play.expect(text("ana@acme.example joined")).toExist();
      yield* play.expect(text("lena@acme.example left")).toExist();
      yield* play.expect(text("Recipients changed")).toExist();
      // The same people again: no line.
      yield* play.expect(text("joined")).toHaveCount(1);
    })
  );
});

test("the header says who sent it, and its details show every address", () => {
  const { api } = setup(
    new FakeMail([
      conversation({
        id: "conv_details",
        subject: "Quarterly numbers",
        from: { name: "Dana Vance", address: "dana@partner.example" },
        to: ["sam@demo.example"],
        cc: ["kate@demo.example"],
        detail: {
          replyToAddresses: ["billing@partner.example"],
          security: {
            verdict: "verified",
            verdictReason: "dmarc_pass",
            fromDomain: "partner.example",
            mailedBy: "bounce.mailer.example",
            signedBy: "partner.example",
            via: "mailer.example",
            forwardedVia: null,
            external: true,
            listUnsubscribe: null,
            warnings: [],
            firstTimeSender: true,
            replyToMismatch: null,
            trusted: false,
          },
        },
      }),
    ])
  );

  return playApp({ url: `${inboxUrl}/inbox/conv_details`, api }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(text("via mailer.example")).toExist();
      yield* play.expect(text("External")).toExist();
      yield* play.expect(text("New sender")).toExist();

      const list = role("group", { name: "Message details" });
      yield* play.expect(list).toBeAbsent();
      yield* play.click(button("Show message details"));
      yield* play
        .expect(inside(list, text("billing@partner.example")))
        .toExist();
      yield* play.expect(inside(list, text("kate@demo.example"))).toExist();
      yield* play.expect(inside(list, text("Verified sender"))).toExist();
      yield* play
        .expect(inside(list, text(" · signed by partner.example")))
        .toExist();
      yield* play.click(button("Hide message details"));
      yield* play.expect(list).toBeAbsent();
    })
  );
});

test("only files the app can show offer a preview", () => {
  const file = (filename: string, contentType: string) => ({
    id: `att_${filename}`,
    filename,
    contentType,
    size: 2048,
    contentId: null,
    disposition: "attachment" as const,
    pdfPreviewStatus: null,
  });

  const { api } = setup(
    new FakeMail([
      conversation({
        id: "conv_files",
        subject: "Files",
        detail: {
          attachments: [
            file("photo.png", "image/png"),
            file("backup.zip", "application/zip"),
            file("invite.ics", "text/calendar"),
          ],
        },
      }),
    ])
  );

  return playApp({ url: `${inboxUrl}/inbox/conv_files`, api }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(button("Preview photo.png")).toExist();
      yield* play.expect(text("backup.zip")).toExist();
      yield* play.expect(button("Preview backup.zip")).toBeAbsent();
      yield* play.expect(button("Preview invite.ics")).toBeAbsent();
    })
  );
});

test("a new forward starts in To, and Cc takes focus when its button opens it", () => {
  const { api } = setup();

  api.answer({
    compose: {
      forwardSource: ({ params }) => ({
        ok: true,
        message: {
          id: params.id,
          conversationId: "conv_demo_offsite",
          fromAddress: "kate@demo.example",
          fromName: "Kate Morgan",
          subject: OFFSITE,
          preview: "Here are the three venues we liked.",
          attachments: [],
          security: null,
        },
      }),
    },
  });

  const field = (name: string) =>
    role("combobox", { name: `${name} recipients` });

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(row(OFFSITE));
      yield* play.click(button("More actions"));
      yield* play.click(role("menuitem", { name: "Forward" }));
      yield* play.expect(field("To")).toBeFocused();
      yield* play.click(button("Cc"));
      yield* play.expect(field("Cc")).toBeFocused();
    })
  );
});

test("a forward of more files than a message takes says how many to remove", () => {
  const { api } = setup();

  api.answer({
    compose: {
      forwardSource: ({ params }) => ({
        ok: true,
        message: {
          id: params.id,
          conversationId: "conv_demo_offsite",
          fromAddress: "kate@demo.example",
          fromName: "Kate Morgan",
          subject: OFFSITE,
          preview: "Here are the three venues we liked.",
          attachments: Array.from({ length: 11 }, (_, index) => ({
            id: `att_${index}`,
            filename: `venue-${index}.pdf`,
            contentType: "application/pdf",
            size: 1000,
            disposition: "attachment",
          })),
          security: null,
        },
      }),
    },
  });

  const tooMany = text("A message takes 10 files at most: remove 1");

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(row(OFFSITE));
      yield* play.click(button("More actions"));
      yield* play.click(role("menuitem", { name: "Forward" }));
      yield* play.expect(tooMany).toExist();
      yield* play.click(button("Remove venue-3.pdf"));
      yield* play.expect(tooMany).toBeAbsent();
    })
  );
});
