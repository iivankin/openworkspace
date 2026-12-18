import { expect, test } from "bun:test";

import { follow, playApp } from "@open-workspace/core/testing/play/app";
import { sam } from "@open-workspace/core/testing/play/demo";
import { origin } from "@open-workspace/core/testing/play/environment";
import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { FakeMail, mailApi } from "./mail.fixture.ts";

const { role } = HtmlLocator;
const { inside, text } = Locator;

test("Settings → Mail apps explains how to connect a JMAP app", () => {
  const api = mailApi(sam, new FakeMail().fakes());
  api.answer({ account: { connectedApps: () => ({ ok: true, apps: [] }) } });

  return playApp({ url: "/settings/mail-apps", api }, (play, browser) =>
    Effect.gen(function* () {
      // A fact to read, with Copy beside it.
      yield* play
        .expect(
          Locator.and(
            role("definition"),
            text(`${origin}/.well-known/jmap`, { exact: false })
          )
        )
        .toExist();
      yield* play
        .expect(role("button", { name: "Copy session URL" }))
        .toExist();

      // What an app may be given, by the mail scopes' own words.
      const scopes = role("list", { name: "What an app may be given" });
      yield* play.expect(inside(scopes, role("listitem"))).toHaveCount(3);
      yield* play.expect(scopes).toHaveText(/Send mail as you/u);

      // Each mailbox the demo administrator can open is an account in the app.
      const accounts = role("list", { name: "Accounts a mail app sees" });
      yield* play.expect(inside(accounts, role("listitem"))).toHaveCount(2);
      yield* play.expect(accounts).toHaveText(/@demo\.example/u);

      yield* play
        .expect(
          text("Apple Mail, Outlook and Gmail can't connect", { exact: false })
        )
        .toExist();

      // Every approved app, mail apps included, is listed in one place.
      yield* follow(
        play,
        inside(
          text("Every app you approve", { exact: false }),
          role("link", { name: "Connected apps" })
        )
      );
      expect(browser.path()).toBe("/settings/connected-apps");
      yield* play
        .expect(role("heading", { name: "Connected apps", level: 1 }))
        .toExist();
    })
  );
});
