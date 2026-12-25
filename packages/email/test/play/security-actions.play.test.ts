/**
 * Sender safety and filters around a message: the block dialog, workspace
 * blocks, the mail archive's status, the menus' filter rules, shared rules
 * changed meanwhile, and what members without organize or send rights see.
 */
import { expect, test } from "bun:test";

import { back, goto, playApp } from "@open-workspace/core/testing/play/app";
import type { AppPlay, Browser } from "@open-workspace/core/testing/play/app";
import { kate, sam } from "@open-workspace/core/testing/play/demo";
import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import type { BlockedSender } from "../../shared/api/groups/mail-admin.ts";
import type { MailRule } from "../../shared/api/groups/organize.ts";
import {
  failure,
  FakeMail,
  has,
  mailApi,
  nth,
  personal,
  support,
} from "./mail.fixture.ts";
import type { MailApiFake, MailFakes } from "./mail.fixture.ts";

const { role } = HtmlLocator;
const { inside, text } = Locator;

const inboxUrl = `/mail/${personal}`;

const openConversation = (play: AppPlay, subject: string) =>
  Effect.gen(function* () {
    yield* play.click(
      role("button", { name: new RegExp(`^Open ${subject}`, "u") })
    );
    yield* play
      .expect(
        inside(
          role("region", { name: "Conversation" }),
          role("heading", { name: subject })
        )
      )
      .toExist();
  });

/** Mailbox blocks: none of the mailbox's own, none for everyone. */
const noBlocks: MailFakes = {
  safety: {
    blockedSenders: () => ({ ok: true, blocked: [], workspace: [] }),
  },
};

/** Administration checks for a newer release: this is the latest. */
const upToDate: MailFakes = {
  adminWorkspace: {
    updates: () => ({
      ok: true,
      checkFailed: false,
      current: "0.8.0",
      latest: "0.8.0",
      releases: [],
    }),
  },
};

/**
 * The page at `path`, loaded while its data fails: it says so with Retry,
 * and Retry loads it. The page, loaded afresh.
 */
const retryUnavailable = (
  browser: Browser,
  api: MailApiFake,
  options: { path: string; api: string; empty: string }
) =>
  Effect.gen(function* () {
    const stop = api.intercept((sent) =>
      sent.path === options.api
        ? failure(503, "UNAVAILABLE", "Unavailable")
        : undefined
    );

    yield* goto(options.path);
    const page = yield* browser.reload();
    const retry = inside(role("alert"), role("button", { name: "Retry" }));
    yield* page.expect(retry).toExist();
    yield* page.expect(text(options.empty, { exact: false })).toBeAbsent();
    stop();
    yield* page.click(retry);

    return page;
  });

test("the block dialog starts unset for each sender", () => {
  const mail = new FakeMail();
  const api = mailApi(sam, { ...mail.fakes(), ...noBlocks });

  const blockDialog = (play: AppPlay, subject: string) =>
    Effect.gen(function* () {
      yield* openConversation(play, subject);
      yield* play.click(
        inside(role("article"), role("button", { name: "More actions" }))
      );
      yield* play.click(role("menuitem", { name: /^Block “/u }));

      return role("dialog", { name: /^Block /u });
    });

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      const first = yield* blockDialog(
        play,
        "Your Workers architecture review"
      );

      yield* play.click(
        inside(first, role("radio", { name: /Everyone at this domain/u }))
      );
      yield* play.click(inside(first, role("checkbox")));
      yield* play.click(inside(first, role("button", { name: "Cancel" })));
      yield* play.expect(first).toBeAbsent();

      const next = yield* blockDialog(play, "The craft behind fast software");
      yield* play
        .expect(inside(next, role("radio", { name: /Only this address/u })))
        .toBeChecked();
      yield* play.expect(inside(next, role("checkbox"))).toBeChecked();
    })
  );
});

const pickAction = (play: AppPlay, name: RegExp) =>
  Effect.gen(function* () {
    yield* play.click(
      inside(role("article"), role("button", { name: "More actions" }))
    );
    yield* play.click(role("menuitem", { name }));
  });

test("Back closes a sender's dialog, not the conversation", () => {
  const api = mailApi(sam, { ...new FakeMail().fakes(), ...noBlocks });
  const subject = "Your Workers architecture review";
  const reading = `${inboxUrl}/inbox/conv_demo_edgeworks`;
  const block = role("dialog", { name: /^Block /u });

  return playApp({ url: inboxUrl, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* openConversation(play, subject);

      for (const [action, dialog] of [
        [/^Block “/u, block],
        [
          /^Filter messages like this/u,
          role("dialog", { name: "Filter messages like this" }),
        ],
      ] as const) {
        yield* pickAction(play, action);
        yield* play.expect(dialog).toExist();
        yield* back;
        yield* play.expect(dialog).toBeAbsent();
        expect(browser.url()).toBe(reading);
      }

      // Cancelled, Back doesn't open it again; a reload keeps it open.
      yield* pickAction(play, /^Block “/u);
      const page = yield* browser.reload();
      yield* page.expect(block).toExist();
      yield* play.click(inside(block, role("button", { name: "Cancel" })));
      expect(browser.url()).toBe(reading);
      yield* back;
      expect(browser.url()).toBe(inboxUrl);
    })
  );
});

test("blocking a sender whose mail moves to Spam leaves the conversation for good", () => {
  const mail = new FakeMail();

  const api = mailApi(sam, {
    ...mail.fakes(),
    safety: {
      ...noBlocks.safety,
      blockSender: ({ payload }) => ({
        ok: true,
        block: {
          pattern: payload.pattern,
          scope: "address",
          workspace: false,
          at: 1,
        },
        places: mail.move(["conv_demo_edgeworks"], { mailboxState: "spam" }),
      }),
    },
  });

  const block = role("dialog", { name: /^Block /u });

  return playApp({ url: inboxUrl, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* openConversation(play, "Your Workers architecture review");
      yield* pickAction(play, /^Block “/u);
      yield* play.click(inside(block, role("button", { name: "Block" })));
      yield* play
        .expect(text("Blocked review@edgeworks.example", { exact: false }))
        .toExist();
      yield* play.expect(block).toBeAbsent();
      expect(browser.url()).toBe(inboxUrl);
      yield* back;
      yield* play.expect(role("article")).toBeAbsent();
      expect(browser.url()).toBe(inboxUrl);
    })
  );
});

test("blocks and unblocks a domain for the whole workspace", () => {
  let blocked: BlockedSender[] = [];
  const domain = "@blocked-in-e2e.example";

  const api = mailApi(sam, {
    ...new FakeMail().fakes(),
    mailAdmin: {
      blockedSenders: () => ({ ok: true, blockedSenders: blocked }),
      blockSender: ({ payload }) => {
        const pattern = payload.pattern.includes("@")
          ? payload.pattern
          : `@${payload.pattern}`;

        blocked = [
          {
            pattern,
            scope: "domain",
            createdByName: "Sam Brooks",
            createdAt: "2026-12-10T09:00:00.000Z",
          },
        ];

        return { ok: true, pattern, moved: null };
      },
      unblockSender: ({ query }) => {
        blocked = blocked.filter((block) => block.pattern !== query.pattern);

        return { ok: true };
      },
    },
  });

  const blocks = role("list", { name: "Senders blocked for everyone" });

  api.answer(upToDate);

  return playApp({ url: "/admin/blocked-senders", api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: "Block a sender" }));
      const form = role("dialog", { name: "Block a sender for everyone" });
      yield* play.expect(form).toExist();
      yield* back;
      yield* play.expect(form).toBeAbsent();
      yield* play.click(role("button", { name: "Block a sender" }));
      yield* play.type(
        inside(form, role("textbox", { name: "Address or domain" })),
        "blocked-in-e2e.example"
      );
      yield* play.click(inside(form, role("button", { name: "Block" })));
      yield* play.expect(text(`${domain} is blocked for everyone`)).toExist();
      yield* play
        .expect(inside(blocks, has(role("listitem"), text(domain))))
        .toHaveText(/Whole domain/u);

      const page = yield* retryUnavailable(browser, api, {
        path: "/admin/blocked-senders",
        api: "/api/admin/blocked-senders",
        empty: "No senders are blocked for everyone",
      });

      yield* page.click(
        inside(blocks, role("button", { name: `Unblock ${domain}` }))
      );
      yield* page.expect(text(`${domain} unblocked`)).toExist();
      yield* page.expect(inside(blocks, text(domain))).toBeAbsent();
    })
  );
});

test("recovers the mail archive status after a load error", () => {
  const api = mailApi(sam, {
    ...new FakeMail().fakes(),
    mailAdmin: {
      archive: () => ({
        ok: true,
        enabled: true,
        years: 10,
        archived: 120,
        pending: 0,
        failed: 0,
        abandoned: 0,
        open: [],
      }),
    },
  });

  api.answer(upToDate);

  return playApp({ url: inboxUrl, api }, (_play, browser) =>
    Effect.gen(function* () {
      const page = yield* retryUnavailable(browser, api, {
        path: "/admin/mail-archive",
        api: "/api/mail/archive",
        empty: "The mail archive is off.",
      });

      yield* page.expect(text("10 years", { exact: true })).toExist();
    })
  );
});

test("offers filter rules in the message menu and under Settings", () => {
  const api = mailApi(sam, { ...new FakeMail().fakes(), ...noBlocks });

  return playApp({ url: inboxUrl, api }, (play) =>
    Effect.gen(function* () {
      yield* openConversation(play, "Your Workers architecture review");

      const more = inside(
        role("article"),
        role("button", { name: "More actions" })
      );

      yield* play.click(more);
      yield* play.expect(role("menuitem", { name: "Report spam" })).toExist();
      yield* play
        .expect(role("menuitem", { name: "Filter messages like this" }))
        .toExist();
      yield* play.click(more);

      // Rules themselves are under Settings → Sorting rules.
      yield* goto("/settings/rules");
      yield* play
        .expect(role("heading", { name: "Sorting rules", level: 1 }))
        .toExist();
      yield* play
        .expect(nth(role("button", { name: "New rule" }), 0))
        .toExist();
    })
  );
});

test("edits and toggles of a shared rule preserve each other", () => {
  const mail = new FakeMail();
  const api = mailApi(sam, { ...mail.fakes(), ...noBlocks });

  mail.rules.set(support, [
    {
      id: "rule_receipts",
      name: "File receipts",
      enabled: true,
      match: "all",
      conditions: [{ type: "hasAttachment" }],
      actions: [{ type: "archive" }],
      stopProcessing: false,
      updatedAt: 1,
    },
  ]);

  /** Another administrator changes the rule meanwhile. */
  const meanwhile = (change: Partial<MailRule>) => {
    const [rule] = mail.rules.get(support) ?? [];

    if (rule) {
      mail.rules.set(support, [
        { ...rule, ...change, updatedAt: rule.updatedAt + 1 },
      ]);
    }
  };

  return playApp({ url: `/mail/${support}`, api }, (play) =>
    Effect.gen(function* () {
      yield* goto(`/settings/rules?mailbox=${support}`);
      const toggle = role("switch", { name: "Turn off File receipts" });
      yield* play.expect(toggle).toExist();

      meanwhile({
        name: "Mark receipts read",
        actions: [{ type: "markRead" }],
      });
      yield* play.click(toggle);
      yield* play
        .expect(role("switch", { name: "Turn on Mark receipts read" }))
        .toBeChecked(false);
      yield* play
        .expect(has(role("listitem"), text("Mark receipts read")))
        .toHaveText(/mark as read/u);

      yield* play.click(role("button", { name: "Edit Mark receipts read" }));
      meanwhile({ enabled: true });
      yield* play.type(role("textbox", { name: "Name" }), "Reviewed receipts");
      yield* play.click(role("button", { name: "Save rule" }));
      yield* play
        .expect(role("switch", { name: "Turn off Reviewed receipts" }))
        .toBeChecked();
    })
  );
});

/** Kate, a member of the support team, with the team's mailbox only. */
function memberMail(options: { canSend: boolean }) {
  const mail = new FakeMail();

  mail.mailboxes.splice(
    0,
    mail.mailboxes.length,
    ...mail.mailboxes
      .filter((mailbox) => mailbox.id === support)
      .map((mailbox) => ({
        ...mailbox,
        canOrganize: false,
        canSend: options.canSend,
      }))
  );

  return mailApi(kate, { ...mail.fakes(), ...noBlocks });
}

test("a shared mailbox member can report mail and view blocks", () => {
  const api = memberMail({ canSend: true });

  const checkMenu = (play: AppPlay, name: string) =>
    Effect.gen(function* () {
      const opener = nth(role("button", { name }), 0);
      yield* play.click(opener);
      yield* play.expect(role("menuitem", { name: "Report spam" })).toExist();
      yield* play.expect(role("menuitem", { name: /^Block “/u })).toBeAbsent();
      yield* play.click(opener);
      yield* play.expect(role("menu", { name })).toBeAbsent();
    });

  return playApp({ url: `/mail/${support}`, api }, (play) =>
    Effect.gen(function* () {
      yield* openConversation(play, "Can we use our own sending domain?");
      yield* checkMenu(play, "More conversation actions");
      yield* checkMenu(play, "More actions");
      yield* goto(`/settings/blocked?mailbox=${support}`);
      const panel = role("main");
      yield* play
        .expect(role("heading", { name: "Blocked senders", level: 1 }))
        .toExist();
      yield* play
        .expect(inside(panel, role("button", { name: "Block" })))
        .toBeAbsent();
      yield* play
        .expect(inside(panel, role("button", { name: /^Unblock /u })))
        .toBeAbsent();
    })
  );
});

test("a read-only team member sees reading actions without send actions", () => {
  const api = memberMail({ canSend: false });

  return playApp({ url: `/mail/${support}`, api }, (play) =>
    Effect.gen(function* () {
      yield* openConversation(play, "Can we use our own sending domain?");
      const article = role("article");
      yield* play
        .expect(inside(article, role("button", { name: /reply|forward/iu })))
        .toBeAbsent();
      yield* play.click(
        inside(article, role("button", { name: "More actions" }))
      );
      const menu = role("menu", { name: "More actions" });
      yield* play
        .expect(inside(menu, role("menuitem", { name: /Print/iu })))
        .toExist();
      yield* play
        .expect(inside(menu, role("menuitem", { name: /reply|forward/iu })))
        .toBeAbsent();
    })
  );
});

for (const [section, path, shown] of [
  ["rules", "rules", "No rules yet"],
  ["ai-sorting", "ai", "Minimum confidence"],
  ["blocked", "blocked-senders", "No blocked senders."],
] as const) {
  test(`settings that couldn't be loaded are asked for again: ${section}`, () => {
    const api = mailApi(sam, { ...new FakeMail().fakes(), ...noBlocks });

    return playApp({ url: inboxUrl, api }, (_, browser) =>
      Effect.gen(function* () {
        const page = yield* retryUnavailable(browser, api, {
          path: `/settings/${section}?mailbox=${personal}`,
          api: `/api/mail/mailboxes/${personal}/${path}`,
          empty: shown,
        });

        yield* page.expect(text(shown, { exact: false })).toExist();
      })
    );
  });
}
