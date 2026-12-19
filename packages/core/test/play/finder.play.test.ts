import { expect, test } from "bun:test";

import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { back, goto, playApp } from "../../testing/play/app.ts";
import { adminApi } from "./admin.fixture.ts";
import { kate, sam } from "./demo.fixture.ts";

const { role } = HtmlLocator;
const { inside } = Locator;

const search = role("combobox", { name: "Search" });

test("the finder opens a person from the keyboard", () => {
  const { api } = adminApi(sam);

  api.answer({ account: { apps: () => ({ ok: true, apps: [] }) } });

  return playApp({ url: "/", api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play
        .expect(role("heading", { name: /^Good \w+, Sam$/u }))
        .toExist();

      // A letter typed outside a field opens the finder with it.
      yield* play.press("m");
      yield* play.expect(search).toHaveValue("m");
      yield* play.expect(role("option", { name: /Kate Morgan/u })).toExist();

      // Clear empties it; on a phone, the collapsed tab closes it.
      yield* play.click(role("button", { name: "Clear search" }));
      yield* play.expect(search).toHaveValue("");
      yield* play.click(role("button", { name: "Close search" }));
      yield* play.expect(search).toBeAbsent();

      // The first result is highlighted as it shows: Enter opens it.
      const result = role("option", { name: /Kate Morgan/u });
      yield* play.press("/");
      yield* play.type(search, "kate");
      yield* play.expect(role("option", { name: /Sam Brooks/u })).toBeAbsent();
      yield* play.expect(result).toHaveAttribute("data-highlighted", "");
      // Each result is a link, which opens in a new tab as well.
      yield* play
        .expect(inside(result, role("link")))
        .toHaveAttribute("href", `/admin/people/${kate.id}`);
      yield* play.keydown(search, "Enter");
      yield* play.expect(search).toBeAbsent();
      expect(browser.path()).toBe(`/admin/people/${kate.id}`);

      // The search is the URL's: Back shows it again, Back again closes it.
      yield* back;
      expect(browser.url()).toBe("/?find=kate");
      yield* play.expect(search).toHaveValue("kate");
      yield* back;
      yield* play.expect(search).toBeAbsent();
      expect(browser.url()).toBe("/");

      // Opened again, Recent leads with it, highlighted too.
      yield* goto("/");
      yield* play.press("/");
      yield* play.expect(role("group", { name: "Recent" })).toExist();
      yield* play
        .expect(inside(role("group", { name: "Recent" }), result))
        .toHaveAttribute("data-highlighted", "");
      yield* play.keydown(search, "Enter");
      yield* play.expect(search).toBeAbsent();
      expect(browser.path()).toBe(`/admin/people/${kate.id}`);
    })
  );
});
