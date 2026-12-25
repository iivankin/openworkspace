/** Invitation and recovery links opened where somebody is signed in already. */
import { expect, test } from "bun:test";

import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { playApp } from "../../testing/play/app.ts";
import { demoApi, kate, sam } from "./demo.fixture.ts";

const { role } = HtmlLocator;
const { text } = Locator;

const preview = {
  ok: true as const,
  accessLink: { name: kate.name, email: "kate@demo.example" },
};

test("an invitation opened by someone signed in says it's for a new account", () =>
  playApp({ url: "/invite/token1", api: demoApi(sam) }, (play, browser) =>
    Effect.gen(function* () {
      yield* play
        .expect(role("heading", { name: `You're signed in as ${sam.name}` }))
        .toExist();
      yield* play
        .expect(role("link", { name: "Go to OpenWorkspace" }))
        .toExist();
      expect(browser.path()).toBe("/invite/token1");
    })
  ));

test("a recovery link for another person says whom it signs out", () => {
  const api = demoApi(sam, { access: { recovery: () => preview } });

  return playApp({ url: "/recover/token1", api }, (play) =>
    Effect.gen(function* () {
      yield* play
        .expect(role("heading", { name: `Recover access, ${kate.name}` }))
        .toExist();
      yield* play
        .expect(text(`You're signed in here as ${sam.name}.`))
        .toExist();
    })
  );
});
