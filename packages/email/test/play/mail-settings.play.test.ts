/**
 * Mail's settings forms: AI sorting and rules in the folder manager,
 * auto-replies and notifications under Settings. The signature's editor is
 * Playwright's (contenteditable and image uploads).
 */
import { expect, test } from "bun:test";

import { goto, openTab, playApp } from "@open-workspace/core/testing/play/app";
import type { AppPlay } from "@open-workspace/core/testing/play/app";
import { sam } from "@open-workspace/core/testing/play/demo";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import {
  FakeMail,
  has,
  hold,
  mailApi,
  nth,
  personal,
  support,
  textMatching,
} from "./mail.fixture.ts";
import type { MailApiFake } from "./mail.fixture.ts";

const { role, label } = HtmlLocator;
const { inside, text } = Locator;

const inboxUrl = `/mail/${personal}`;
const aiPath = `/api/mail/mailboxes/${personal}/ai`;
const autoReplyPath = `/api/mail/mailboxes/${personal}/auto-reply`;

function setup() {
  const mail = new FakeMail();
  const api = mailApi(sam, mail.fakes());

  return { mail, api };
}

/** Settings → AI sorting or Sorting rules, for your own mailbox. */
const openOrganizer = (section: "ai-sorting" | "rules") =>
  goto(`/settings/${section}`);

/** Opens a kit select and picks the option named `option`. */
const pick = (play: AppPlay, select: Locator.Locator, option: string) =>
  Effect.gen(function* () {
    yield* play.click(select);
    yield* play.click(role("option", { name: option }));
  });

/** Settings → Auto-reply shows the reply; Edit opens its form. */
const editAutoReply = (play: AppPlay) =>
  Effect.gen(function* () {
    yield* goto("/settings/auto-reply");
    yield* play.click(
      role("button", { name: "Edit the auto-reply for sam@demo.example" })
    );
  });

/** The auto-reply's Save waits for its editors to report their last edits. */
const editorsSettle = TestClock.adjust("250 millis");

/** Returning to a stale tab: ten minutes on, hidden, then visible again. */
const returnToTab = Effect.gen(function* () {
  yield* TestClock.adjust("10 minutes");
  yield* TestHost.setVisible(false);
  yield* TestHost.setVisible(true);
  yield* TestHost.settle;
});

/** Holds the first save while the field is changed again, then saves again. */
const editDuringSave = (
  play: AppPlay,
  api: MailApiFake,
  options: {
    readonly field: Locator.Locator;
    readonly save: Locator.Locator;
    readonly path: string;
    /** A form in a dialog closes once saved; one on the page disables Save. */
    readonly saved: "closes" | "disables";
    /** Waits for what Save waits for before it sends. */
    readonly settle?: Effect.Effect<void>;
  }
) =>
  Effect.gen(function* () {
    const { field, save, path } = options;
    const settle = options.settle ?? Effect.void;

    const first = hold(
      api,
      (sent) => sent.method === "PUT" && sent.path === path
    );

    yield* play.type(field, "First edit");
    yield* play.click(save);
    yield* settle;
    expect(api.requests("PUT", path)).toHaveLength(1);
    yield* play.type(field, "Second edit");
    yield* first.release;

    yield* play.expect(save).toBeDisabled(false);
    yield* play.expect(field).toHaveValue("Second edit");
    yield* play.click(save);
    yield* settle;
    expect(api.requests("PUT", path)).toHaveLength(2);

    // Save reads "Saving…" meanwhile: the dialog going is what says it saved.
    yield* options.saved === "closes"
      ? play.expect(has(role("dialog"), field)).toBeAbsent()
      : play.expect(save).toBeDisabled();
  });

test("AI rules keep the edit made during Save", () => {
  const { api } = setup();
  const field = label("Classification rules");

  return playApp({ url: inboxUrl, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* openOrganizer("ai-sorting");
      yield* editDuringSave(play, api, {
        field,
        save: role("button", { name: "Save rules" }),
        path: aiPath,
        saved: "disables",
      });

      // The page is the URL's: a reload shows it again.
      const reloaded = yield* browser.reload();
      yield* reloaded.expect(field).toHaveValue("Second edit");
    })
  );
});

test("a rule can match a specific mailing list", () => {
  const { api } = setup();
  const name = "List receipts";
  const value = role("textbox", { name: "Value" });

  const result = textMatching(/Matches \d+ of the last \d+ incoming messages/u);

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* openOrganizer("rules");
      yield* play.click(nth(role("button", { name: "New rule" }), 0));
      yield* play.type(role("textbox", { name: "Name" }), name);
      // The rule's pickers are kit selects: open one, pick an option.
      yield* pick(
        play,
        role("combobox", { name: "Condition" }),
        "Mailing list"
      );
      yield* pick(play, role("combobox", { name: "Comparison" }), "contains");
      yield* play.click(role("button", { name: "Test on recent mail" }));
      yield* play.expect(text("Enter part of the list ID")).toExist();
      yield* play.type(value, "news.example.com");
      yield* play.click(role("button", { name: "Test on recent mail" }));
      yield* play.expect(result).toExist();

      yield* play.click(role("button", { name: "Action" }));

      // A second action: Trash can't go with the first one, a move.
      const extra = nth(role("combobox", { name: "Action" }), 1);
      // Only the open select's list is shown.
      const extraList = role("listbox", { name: "Action" });
      yield* play.click(extra);
      yield* play.expect(extraList).toHaveCount(1);
      yield* play
        .expect(inside(extraList, role("option", { name: "Mark as read" })))
        .toExist();
      yield* play
        .expect(inside(extraList, role("option", { name: "Move to Trash" })))
        .toBeAbsent();
      yield* play.click(
        inside(extraList, role("option", { name: "Mark as read" }))
      );
      yield* play.expect(result).toExist();
      // A changed condition hasn't been tested.
      yield* play.type(value, "newsletters.example.com");
      yield* play.expect(result).toBeAbsent();
      yield* play.click(role("button", { name: "Create rule" }));
      yield* play.click(role("button", { name: `Edit ${name}` }));
      yield* play.expect(value).toHaveValue("newsletters.example.com");
    })
  );
});

test("auto-reply saves only the entered interval", () => {
  const { mail, api } = setup();

  const interval = nth(role("spinbutton", { name: /The same sender/u }), 0);

  const save = role("button", { name: "Save auto-reply" });

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* editAutoReply(play);
      // Forms say what's wrong when saved, and keep it unsaved.
      yield* play.type(interval, "60");
      yield* play.click(save);
      yield* play
        .expect(text("Enter a whole number of days from 1 to 30"))
        .toExist();
      expect(api.requests("PUT", autoReplyPath)).toHaveLength(0);
      yield* play.type(interval, "12");
      yield* play.click(save);
      yield* editorsSettle;
      yield* play.expect(text("Auto-reply saved")).toExist();
      expect(mail.autoReplies.get(personal)?.replyIntervalDays).toBe(12);

      // Opened again, the editor shows what was saved; so does a link to it.
      yield* play.click(
        role("button", { name: "Edit the auto-reply for sam@demo.example" })
      );
      yield* play.expect(interval).toHaveValue("12");
      yield* goto("/settings/auto-reply");
      yield* play.expect(interval).toBeAbsent();
      yield* goto(`/settings/auto-reply?dialog=auto-reply:${personal}`);
      yield* play.expect(interval).toHaveValue("12");
    })
  );
});

test("auto-reply's end is a typed or picked date and a time", () => {
  const { mail, api } = setup();

  const end = role("textbox", { name: "End" });
  const endTime = role("textbox", { name: "End time" });
  const save = role("button", { name: "Save auto-reply" });

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* editAutoReply(play);
      // No day, no time.
      yield* play.expect(endTime).toBeDisabled();

      // The calendar opens and closes from its button. (Escape is the
      // kit's own document listener, which TestHost doesn't run.)
      const calendar = role("button", { name: "Choose the end date" });
      yield* play.click(calendar);
      yield* play.expect(calendar).toHaveAttribute("aria-expanded", "true");
      yield* play.expect(role("grid")).toExist();
      yield* play.click(calendar);
      yield* play.expect(calendar).toHaveAttribute("aria-expanded", "false");

      // A typed day gets 09:00 until a time is typed.
      yield* play.focus(end);
      yield* play.type(end, "12/24/2026");
      yield* play.blur(end);
      yield* play.expect(endTime).toHaveValue("9:00 AM");
      yield* play.focus(endTime);
      yield* play.type(endTime, "5:30 PM");
      yield* play.blur(endTime);
      yield* play.click(save);
      yield* editorsSettle;
      yield* play.expect(text("Auto-reply saved")).toExist();
      // The browser's own time zone: what it shows is what it means.
      expect(mail.autoReplies.get(personal)?.endsAt).toBe(
        new Date(2026, 11, 24, 17, 30).toISOString()
      );

      // Cleared, it runs until turned off.
      yield* play.click(
        role("button", { name: "Edit the auto-reply for sam@demo.example" })
      );
      yield* play.expect(end).toHaveValue("12/24/2026");
      yield* play.click(role("button", { name: "Clear the end" }));
      yield* play.expect(end).toHaveValue("");
      yield* play.click(save);
      yield* editorsSettle;
      expect(mail.autoReplies.get(personal)?.endsAt).toBeNull();
    })
  );
});

test("auto-reply keeps the subject edited during Save", () => {
  const { mail, api } = setup();
  const field = nth(label("Subject"), 0);

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* editAutoReply(play);
      yield* editDuringSave(play, api, {
        field,
        save: role("button", { name: "Save auto-reply" }),
        path: autoReplyPath,
        saved: "closes",
        settle: editorsSettle,
      });
      expect(mail.autoReplies.get(personal)?.inside.subject).toBe(
        "Second edit"
      );
      yield* play.click(
        role("button", { name: "Edit the auto-reply for sam@demo.example" })
      );
      yield* play.expect(field).toHaveValue("Second edit");
    })
  );
});

for (const editor of ["auto-reply", "AI sorting"] as const) {
  test(`${editor} keeps unsaved input after a failed background refresh`, () => {
    const { api } = setup();
    const autoReply = editor === "auto-reply";
    const path = autoReply ? autoReplyPath : aiPath;

    const field = nth(label(autoReply ? "Subject" : "Classification rules"), 0);

    const reads = () => api.requests("GET", path).length;

    return playApp({ url: inboxUrl, api }, (play) =>
      Effect.gen(function* () {
        yield* autoReply ? editAutoReply(play) : openOrganizer("ai-sorting");
        yield* play.type(field, "Keep this edit");

        // Returning to a stale tab reads it again, which fails.
        const unavailable = api.intercept((sent) =>
          sent.path === path ? new Response(null, { status: 503 }) : undefined
        );

        let before = reads();
        yield* returnToTab;
        expect(reads()).toBeGreaterThan(before);
        unavailable();
        yield* play.expect(field).toHaveValue("Keep this edit");

        before = reads();
        yield* returnToTab;
        expect(reads()).toBeGreaterThan(before);
        yield* play.expect(field).toHaveValue("Keep this edit");
      })
    );
  });
}

test("AI sorting takes typing after a failed background refresh", () => {
  const { api } = setup();
  const field = label("Classification rules");

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* openOrganizer("ai-sorting");

      // Nothing typed yet when the refresh fails: the form still takes edits.
      const unavailable = api.intercept((sent) =>
        sent.path === aiPath ? new Response(null, { status: 503 }) : undefined
      );

      yield* returnToTab;
      yield* play.type(field, "Typed after it failed");
      unavailable();
      yield* play.expect(field).toHaveValue("Typed after it failed");
      yield* play
        .expect(role("button", { name: "Save rules" }))
        .toBeDisabled(false);
    })
  );
});

test("auto-reply saved after a failed background refresh keeps its unedited message", () => {
  const { mail, api } = setup();

  const message = (subject: string, html: string) => ({
    enabled: true,
    subject,
    html,
    images: [],
  });

  mail.autoReplies.set(personal, {
    enabled: true,
    startsAt: null,
    endsAt: null,
    replyIntervalDays: 4,
    inside: message("Away", "<p>Back on Monday.</p>"),
    outside: {
      ...message("Away", "<p>Back on Monday.</p>"),
      audience: "everyone",
    },
    updatedAt: "2026-12-09T09:00:00.000Z",
  });

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* editAutoReply(play);
      yield* play.type(nth(label("Subject"), 0), "Away this week");

      // Returning to a stale tab reads it again, which fails.
      const unavailable = api.intercept((sent) =>
        sent.method === "GET" && sent.path === autoReplyPath
          ? new Response(null, { status: 503 })
          : undefined
      );

      yield* returnToTab;
      yield* play.click(role("button", { name: "Save auto-reply" }));
      yield* editorsSettle;
      yield* TestHost.settle;
      unavailable();

      // The messages it didn't touch go as they were saved, not empty.
      const saved = mail.autoReplies.get(personal);
      expect(saved?.inside.subject).toBe("Away this week");
      expect(saved?.inside.html).toContain("Back on Monday.");
      expect(saved?.outside.html).toContain("Back on Monday.");
    })
  );
});

test("auto-reply reports a failed mailbox list load", () => {
  const { api } = setup();

  api.intercept((sent) =>
    sent.path === "/api/mail/auto-replies"
      ? new Response(null, { status: 503 })
      : undefined
  );

  return playApp({ url: "/settings/auto-reply", api }, (play) =>
    Effect.gen(function* () {
      yield* play
        .expect(has(role("alert"), text("Couldn't load your mailboxes")))
        .toExist();
      yield* play.expect(text("You have no mailbox of your own.")).toBeAbsent();
    })
  );
});

test("Settings → Notifications keeps a mailbox turned off, below this device's switch", () => {
  const { mail, api } = setup();
  const mailbox = nth(role("switch"), 0);

  // This device's switch: the server can send Web Push.
  api.answer({
    account: {
      pushConfig: () => ({
        ok: true,
        enabled: true,
        publicKey: "BPlay",
        error: null,
      }),
    },
  });

  const saved = () =>
    api.bodies("PUT", /^\/api\/notifications\/preferences\//u);

  return playApp({ url: "/settings/notifications", api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.expect(text("This device", { exact: true })).toExist();
      yield* play.expect(mailbox).toBeChecked();
      yield* play.click(mailbox);
      expect(saved()).toEqual([{ enabled: false }]);
      expect(mail.muted.has(personal)).toBe(true);

      const reloaded = yield* browser.reload();
      yield* reloaded.expect(mailbox).toBeChecked(false);
    })
  );
});

test("editing an auto-reply keeps it off after the Inbox banner turns it off", () => {
  const { mail, api } = setup();

  const message = {
    enabled: true,
    subject: null,
    html: "<p>Away</p>",
    images: [],
  };

  mail.autoReplies.set(personal, {
    enabled: true,
    startsAt: null,
    endsAt: null,
    replyIntervalDays: 4,
    inside: message,
    outside: { ...message, audience: "everyone" },
    updatedAt: "2026-12-09T09:00:00.000Z",
  });

  const save = role("button", { name: "Save auto-reply" });

  const toggle = nth(
    role("switch", { name: /Send automatic replies from/u }),
    0
  );

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* editAutoReply(play);
      yield* play.type(nth(label("Subject"), 0), "Back Monday");

      // Another tab opens the shared mailbox, then the personal one, and
      // turns the auto-reply off from its banner.
      const readsBefore = api.sent.length;
      const tab = yield* openTab(`/mail/${support}/inbox`);
      yield* tab.play.expect(role("heading", { name: "Inbox" })).toExist();
      yield* tab.goto(`${inboxUrl}/inbox`);
      const off = role("button", { name: "Turn off" });
      yield* tab.play.click(off);
      yield* tab.play.expect(off).toBeAbsent();

      const reads = api.sent
        .slice(readsBefore)
        .filter((sent) => sent.method === "GET")
        .map((sent) => sent.path);

      expect(reads).not.toContain("/api/mail/auto-replies");
      expect(reads).not.toContain(`/api/mail/mailboxes/${support}/auto-reply`);
      expect(reads).toContain(autoReplyPath);

      // This tab's Save keeps it off, with the subject edited here.
      yield* play.click(save);
      yield* editorsSettle;
      yield* play.expect(save).toBeAbsent();
      yield* play.click(
        role("button", { name: "Edit the auto-reply for sam@demo.example" })
      );
      yield* play.expect(toggle).toBeChecked(false);
      expect(mail.autoReplies.get(personal)).toMatchObject({
        enabled: false,
        inside: { subject: "Back Monday" },
      });

      yield* play.click(toggle);
      yield* play.click(save);
      yield* editorsSettle;
      expect(mail.autoReplies.get(personal)?.enabled).toBe(true);
    })
  );
});
