/**
 * The mail screen the app opens at starts from mail's part of
 * /api/bootstrap: the mailbox list, the mailbox's folders and the folder's
 * first page, which the server read with the session check. What comes
 * after asks the server.
 */
import { expect, test } from "bun:test";

import { back, follow, playApp } from "@open-workspace/core/testing/play/app";
import {
  bootstrapFor,
  demoWorkspace,
  sam,
} from "@open-workspace/core/testing/play/demo";
import { origin } from "@open-workspace/core/testing/play/environment";
import { Effect, Layer } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { Shell, shellProps } from "../../../core/app/app.ts";
import { ShellRoute } from "../../../core/app/shell-routes.ts";
import { conversation, FakeMail, mailApi, personal } from "./mail.fixture.ts";

const { role } = HtmlLocator;
const { inside } = Locator;

const OFFSITE = "Venue shortlist for the offsite";

const list = role("region", { name: "Conversation list" });

const row = (subject: string) =>
  inside(list, role("button", { name: new RegExp(`^Open ${subject}`, "u") }));

/**
 * A request to a fake as its parts. SAFETY: FakeMail's fakes read only
 * `params` and `query`, never the server request around them.
 */
const parts = (request: {
  readonly params?: { readonly id: string };
  readonly query?: {
    readonly mailboxId: string;
    readonly folder: string;
    readonly limit: number;
  };
}) => request as never;

/** Answers `fake` the way the server would, without the `ok` an API answer carries. */
const bodyOf = async <A extends { readonly ok: boolean }>(
  answer: A | Effect.Effect<A, unknown>
) => {
  const { ok: _ok, ...body } = Effect.isEffect(answer)
    ? await Effect.runPromise(answer)
    : answer;

  return body;
};

/** The app whose /api/bootstrap for /mail/<personal> carries mail's part, read once now. */
async function startedMail() {
  const mail = new FakeMail();
  const fakes = mail.fakes();
  const api = mailApi(sam, fakes);
  const { mailboxes, conversations } = fakes;

  if (!mailboxes?.list || !mailboxes.folders || !conversations?.list) {
    throw new Error("FakeMail fakes the mailbox list, folders and lists");
  }

  // What worker/mail/bootstrap.ts adds for /mail/<personal>.
  const startup = {
    ...(await bodyOf(mailboxes.list(parts({})))),
    mailbox: {
      id: personal,
      folder: "inbox",
      folders: await bodyOf(
        mailboxes.folders(parts({ params: { id: personal } }))
      ),
      conversations: await bodyOf(
        conversations.list(
          parts({ query: { mailboxId: personal, folder: "inbox", limit: 25 } })
        )
      ),
    },
  };

  const workspace = demoWorkspace();

  api.answer({
    session: {
      bootstrap: () => ({
        ...bootstrapFor(api, workspace),
        modules: { email: startup },
      }),
    },
  });

  return { mail, api };
}

test("the first mail screen starts from the session check, and asks the server after", async () => {
  const { api } = await startedMail();

  await playApp({ url: `/mail/${personal}`, api }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(row(OFFSITE)).toExist();

      // Shown without asking again. (The mailbox list is asked for again
      // here all the same: the environment refuses the realtime socket, and a
      // refused socket refreshes the list.)
      expect(
        api.requests("GET", `/api/mail/mailboxes/${personal}/folders`)
      ).toHaveLength(0);
      expect(api.requests("GET", "/api/mail/conversations")).toHaveLength(0);

      // Another folder is the server's.
      yield* follow(
        play,
        inside(
          role("navigation", { name: "Folders" }),
          role("link", { name: /^Archive/u })
        )
      );
      yield* play.expect(row(OFFSITE)).toBeAbsent();
      expect(
        api.requests("GET", "/api/mail/conversations").length
      ).toBeGreaterThan(0);
    })
  );
});

test("a list restored by a reload after Back shows what came since", async () => {
  const { mail, api } = await startedMail();

  await playApp({ url: `/mail/${personal}`, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.click(row(OFFSITE));
      yield* back;

      // The browser's reload: a fresh app on the same history, whose entry
      // keeps the list, so it asks the server before the session check answers.
      const page = yield* Effect.provideContext(
        HtmlPlay.make(Shell, shellProps(origin)),
        yield* Layer.build(
          Router.memory({ routes: ShellRoute, history: browser.history })
        )
      );

      yield* page.expect(row(OFFSITE)).toExist();
      mail.conversations.push(
        conversation({
          id: "conv_new",
          subject: "Just in",
          at: "2026-12-10T10:00:00.000Z",
        })
      );
      mail.touch();

      // Archiving asks for the list again: the server's, not the start's.
      yield* page.click(
        inside(list, role("button", { name: `Select ${OFFSITE}` }))
      );
      yield* page.click(role("button", { name: "Archive selected" }));
      yield* page.expect(row("Just in")).toExist();
      yield* page.expect(row(OFFSITE)).toBeAbsent();
    })
  );
});
