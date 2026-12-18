/**
 * Home with only mail installed: unread mail and "Your apps" make two
 * widgets (the account card doesn't count), short of three, so "/" opens
 * mail and the phone's tab bar has your account in Home's place.
 */
import { expect, test } from "bun:test";

import { playApp } from "@open-workspace/core/testing/play/app";
import { sam } from "@open-workspace/core/testing/play/demo";
import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { FakeMail, mailApi } from "./mail.fixture.ts";

const { role } = HtmlLocator;
const { inside } = Locator;

const tab = (name: string) =>
  inside(role("navigation", { name: "Apps" }), role("link", { name }));

for (const phone of [false, true]) {
  const where = phone ? " (phone)" : "";

  test(`without apps, "/" opens mail and the rail has no Home${where}`, () => {
    const api = mailApi(sam, new FakeMail().fakes());

    return playApp({ url: "/", api, phone }, (play, browser) =>
      Effect.gen(function* () {
        yield* play.expect(role("heading", { name: "Inbox" })).toExist();
        expect(browser.path()).toMatch(/^\/mail/u);
        yield* play.expect(tab("Home")).toBeAbsent();
        // The logo leads to mail; the phone's tab bar gets the account.
        yield* play.expect(tab("Mail")).toExist();

        if (phone) yield* play.expect(tab("Account")).toExist();
      })
    );
  });

  test(`with apps, mail alone is still too little for Home${where}`, () => {
    const api = mailApi(sam, new FakeMail().fakes());

    api.answer({
      account: {
        apps: () => ({
          ok: true,
          apps: [
            {
              id: "grafana",
              name: "Grafana",
              protocol: "oidc",
              launchUrl: "https://grafana.example",
            },
          ],
        }),
      },
    });

    return playApp({ url: "/", api, phone }, (play, browser) =>
      Effect.gen(function* () {
        yield* play.expect(role("heading", { name: "Inbox" })).toExist();
        expect(browser.path()).toMatch(/^\/mail/u);
        yield* play.expect(tab("Home")).toBeAbsent();

        if (phone) yield* play.expect(tab("Account")).toExist();
      })
    );
  });
}
