/**
 * The composer over a fake mail server that keeps drafts: what becomes of a
 * message whose send fails, while it is open and after it went. The tests
 * forward a message, which needs no text of its own: the editor's text needs
 * a real browser (test/e2e).
 */
import { expect, test } from "bun:test";

import { back, goto, playApp } from "@open-workspace/core/testing/play/app";
import type { AppPlay } from "@open-workspace/core/testing/play/app";
import { sam } from "@open-workspace/core/testing/play/demo";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import type { SavedDraft } from "../../shared/api/groups/compose.ts";
import { FakeMail, failure, hold, mailApi, personal } from "./mail.fixture.ts";
import type { MailApiFake, SentRequest } from "./mail.fixture.ts";

const { role } = HtmlLocator;
const { inside, text } = Locator;

const OFFSITE = "Venue shortlist for the offsite";

/** The window that writes a message. */
const composer = role("dialog", { name: "New message" });

const inComposer = (name: string) => inside(composer, role("button", { name }));

/** The server's own fault: the message may have been sent. */
const lost = () => failure(500, "INTERNAL_ERROR", "Something went wrong");

const isForward = (sent: SentRequest) =>
  sent.method === "POST" && sent.path.endsWith("/forward");

/** The drafts the server holds, by id. */
function draftsOf(api: MailApiFake) {
  const drafts = new Map<string, SavedDraft>();

  api.answer({
    compose: {
      recipientSuggestions: () => ({ ok: true, suggestions: [] }),
      forwardSource: () => ({
        ok: true,
        message: {
          id: "msg_conv_demo_offsite",
          conversationId: "conv_demo_offsite",
          fromAddress: "kim@example.com",
          fromName: "Kim",
          subject: "Venue shortlist",
          preview: "Three venues",
          attachments: [],
          security: null,
        },
      }),
      preflight: () => ({
        ok: true,
        externalizedAttachments: 0,
        linkedForwardedIds: [],
        linkedUploadIds: [],
      }),
      saveDraft: ({ params, payload }) => {
        const version = (drafts.get(params.id)?.version ?? 0) + 1;

        const draft: SavedDraft = {
          id: params.id,
          kind: payload.kind,
          sourceEmailId: payload.sourceEmailId ?? null,
          forwardedAttachmentIds: payload.forwardedAttachmentIds ?? null,
          conversationId: null,
          replyMode: null,
          to: payload.to ?? [],
          cc: [],
          bcc: [],
          replyTo: null,
          subject: "",
          bodyText: payload.bodyText ?? "",
          bodyHtml: null,
          editorHtml: null,
          attachments: [],
          version,
          updatedAt: "2026-09-01T10:00:00.000Z",
        };

        drafts.set(params.id, draft);

        return { ok: true, draft };
      },
    },
  });

  return drafts;
}

function setup() {
  const mail = new FakeMail();
  const api = mailApi(sam, mail.fakes());

  return { mail, api, drafts: draftsOf(api) };
}

/** Forwards the first message to kim@example.com, up to Send. */
const forwardTo = (play: AppPlay, address: string) =>
  Effect.gen(function* () {
    yield* play.click(
      role("button", { name: new RegExp(`^Open ${OFFSITE}`, "u") })
    );
    yield* play.click(role("button", { name: "More actions" }));
    yield* play.click(role("menuitem", { name: "Forward" }));

    const to = inside(composer, role("combobox", { name: "To recipients" }));
    yield* play.type(to, address);
    yield* play.keydown(to, "Enter");
  });

test("a send that fails after the person left leaves the message in Drafts", () => {
  const { api, drafts } = setup();

  return playApp({ url: `/mail/${personal}`, api }, (play) =>
    Effect.gen(function* () {
      yield* forwardTo(play, "kim@example.com");

      const send = hold(api, isForward, lost);
      yield* play.click(inComposer("Send"));
      yield* goto("/settings");
      yield* send.release;

      yield* play.expect(text("Message saved in Drafts.")).toExist();
      expect([...drafts.values()].map((draft) => draft.to)).toEqual([
        ["kim@example.com"],
      ]);
    })
  );
});

test("a message sent without its answer arriving isn't saved to be sent again", () => {
  const { api, drafts } = setup();

  return playApp({ url: `/mail/${personal}`, api }, (play) =>
    Effect.gen(function* () {
      yield* forwardTo(play, "kim@example.com");

      const send = hold(api, isForward, () => {
        // Accepted: the draft it names goes with it, and can't be saved again.
        drafts.clear();
        api.intercept((sent) =>
          sent.method === "PUT"
            ? Response.json(
                {
                  ok: false,
                  error: { code: "DRAFT_CHANGED", message: "Draft changed" },
                  draft: null,
                },
                { status: 409 }
              )
            : undefined
        );

        return lost();
      });

      yield* play.click(inComposer("Send"));
      yield* goto("/settings");
      yield* send.release;

      yield* play
        .expect(
          text(
            "Delivery could not be confirmed. Check Sent before sending again."
          )
        )
        .toExist();
      expect(drafts.size).toBe(0);
    })
  );
});

test("a failed send says why in the composer until an edit, and goes again as the same message", () => {
  const { api } = setup();

  const problem =
    "Something went wrong. Delivery could not be confirmed. Check Sent before sending again.";

  return playApp({ url: `/mail/${personal}`, api }, (play) =>
    Effect.gen(function* () {
      yield* forwardTo(play, "kim@example.com");
      api.intercept((sent) => (isForward(sent) ? lost() : undefined));
      yield* play.click(inComposer("Send"));

      // There, and not in a notice over it too.
      const said = inside(composer, role("alert"));
      yield* play.expect(said).toHaveText(problem);
      yield* play.expect(text(problem)).toExist();

      // Nothing the app does on its own takes it away.
      yield* TestClock.adjust("10 seconds");
      yield* TestHost.settle;
      yield* play.expect(said).toHaveText(problem);

      yield* play.click(inComposer("Send"));

      // The same request (its id included), so the server sends it once.
      const [first, ...again] = api.bodies("POST", /\/forward$/u);
      expect(again.length).toBeGreaterThan(1);
      expect(again).toEqual(again.map(() => first));

      yield* play.click(inComposer("Cc"));
      yield* play.type(
        inside(composer, role("combobox", { name: "Cc recipients" })),
        "l"
      );
      yield* play.expect(said).toBeAbsent();
    })
  );
});

test("Back over the discard question closes only the question", () => {
  const { api, drafts } = setup();
  const question = role("alertdialog", { name: "Discard this draft?" });

  return playApp({ url: `/mail/${personal}`, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* forwardTo(play, "kim@example.com");
      const open = browser.url();
      yield* play.click(inComposer("Discard draft"));
      yield* play.expect(question).toExist();

      yield* back;
      yield* play.expect(question).toBeAbsent();
      yield* play.expect(composer).toExist();
      expect(browser.url()).toBe(open);

      // The next one closes the message, kept in Drafts.
      yield* back;
      yield* play.expect(composer).toBeAbsent();
      expect(drafts.size).toBe(1);
    })
  );
});

test("Back over a reply's discard question stays in the conversation", () => {
  const { api, mail } = setup();

  mail.get("conv_demo_offsite").detail = {
    replyPlan: {
      defaultMode: "reply",
      actions: [
        { mode: "reply", label: "Reply", to: ["kim@example.com"], cc: [] },
      ],
    },
  };
  const url = `/mail/${personal}/inbox/conv_demo_offsite`;
  const question = role("alertdialog", { name: "Discard this reply?" });

  return playApp({ url: `/mail/${personal}`, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.click(
        role("button", { name: new RegExp(`^Open ${OFFSITE}`, "u") })
      );
      yield* play.click(role("button", { name: "Reply to this message" }));
      yield* play.click(role("button", { name: "Cc" }));
      yield* play.type(role("combobox", { name: "Cc recipients" }), "l");
      yield* TestClock.adjust("10 seconds");
      yield* TestHost.settle;
      yield* play.click(role("button", { name: "Discard reply" }));
      yield* play.expect(question).toExist();

      yield* back;
      yield* play.expect(question).toBeAbsent();
      yield* play.expect(role("button", { name: "Discard reply" })).toExist();
      expect(browser.path()).toBe(url);
    })
  );
});
