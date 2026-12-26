import { expect, test } from "bun:test";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { follow, goto, playApp } from "../../testing/play/app.ts";
import { demoApi, kate, sam, upToDate } from "./demo.fixture.ts";

const { role } = HtmlLocator;
const { inside } = Locator;

const accountCard = inside(
  role("main"),
  role("link", { name: /Account and settings/u })
);

const fakes = {
  account: { apps: () => ({ ok: true as const, apps: [] }) },
  adminWorkspace: { updates: () => upToDate },
};

// Core alone: no module provides a home, so a signed-in person gets core's.
for (const phone of [false, true]) {
  test(`signed-in home leads to settings and administration without modules${phone ? " (phone)" : ""}`, () =>
    playApp({ url: "/", api: demoApi(sam, fakes), phone }, (play, browser) =>
      Effect.gen(function* () {
        yield* play
          .expect(role("heading", { name: /^Good \w+, Sam$/u }))
          .toExist();

        expect(play.root.head().title).toBe("Home · OpenWorkspace");

        // The account card is the door to Account and settings.
        yield* follow(play, accountCard);
        expect(browser.path()).toBe("/settings");
        expect(play.root.head().title).toBe("Settings · OpenWorkspace");
        yield* play
          .expect(role("heading", { name: "Profile", level: 1 }))
          .toExist();

        // The rail leads there too, above the photo.
        yield* play
          .expect(
            inside(
              role("navigation", { name: "Apps" }),
              role("link", { name: "Administration" })
            )
          )
          .toExist();

        // Settings lists it under the workspace too (a desktop hides that
        // group: the rail has it).
        yield* follow(
          play,
          inside(
            role("navigation", { name: "Settings" }),
            role("link", { name: "Administration" })
          )
        );

        // A phone lists the sections first; a wider screen opens the first one.
        expect(browser.path()).toBe(phone ? "/admin" : "/admin/branding");

        if (phone) {
          yield* follow(play, role("link", { name: "Branding" }));
        }

        expect(browser.path()).toBe("/admin/branding");
        yield* play
          .expect(role("heading", { name: "Branding", level: 1 }))
          .toExist();
        yield* play
          .expect(role("region", { name: "Workspace name" }))
          .toExist();

        // A module's route is not there: it falls back to the home.
        yield* goto("/mail");
        yield* play
          .expect(role("heading", { name: /^Good \w+, Sam$/u }))
          .toExist();
        expect(browser.path()).toBe("/");

        // Signing out is on the account card in Settings.
        yield* goto(phone ? "/settings" : "/settings/profile");
        yield* play.click(role("button", { name: "Sign out" }));
        yield* play
          .expect(role("heading", { name: "Sign in to OpenWorkspace" }))
          .toExist();
      })
    ));
}

test("a member's home has no administration", () =>
  playApp({ url: "/", api: demoApi(kate, fakes) }, (play) =>
    Effect.gen(function* () {
      yield* play
        .expect(role("heading", { name: /^Good \w+, Kate$/u }))
        .toExist();
      yield* follow(play, accountCard);
      yield* play
        .expect(role("heading", { name: "Profile", level: 1 }))
        .toExist();
      yield* play.expect(role("link", { name: "Administration" })).toBeAbsent();
    })
  ));

test("a page that comes back from the background shows the time it is now", () =>
  playApp({ url: "/", api: demoApi(sam, fakes) }, (play) =>
    Effect.gen(function* () {
      yield* play
        .expect(role("heading", { name: "Good evening, Sam" }))
        .toExist();
      yield* TestHost.setVisible(false);
      yield* TestClock.adjust("8 hours");
      yield* TestHost.setVisible(true);
      yield* TestHost.settle;
      yield* play
        .expect(role("heading", { name: "Good morning, Sam" }))
        .toExist();
    })
  ));
