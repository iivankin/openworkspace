import { expect, test } from "bun:test";

import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { demoUpdates } from "../../dev/seed/updates.ts";
import type { Updates } from "../../shared/api/groups/admin-workspace.ts";
import { follow, playApp } from "../../testing/play/app.ts";
import { demoApi, sam } from "./demo.fixture.ts";

const { role } = HtmlLocator;
const { inside, text } = Locator;

const backupsOff = {
  ok: true as const,
  enabled: false,
  keepDays: null,
  keepWeeks: null,
  latest: null,
};

for (const phone of [false, true]) {
  test(`an admin can read release notes and dismiss just the offered version${phone ? " (phone)" : ""}`, () => {
    let updates: Updates = { ok: true, checkFailed: false, ...demoUpdates };

    const api = demoApi(sam, {
      adminWorkspace: {
        updates: () => updates,
        backups: () => backupsOff,
      },
    });

    // A phone lists the sections at /admin; a wider screen shows them beside one.
    return playApp(
      { url: phone ? "/admin" : "/admin/backups", api, phone },
      (play, browser) =>
        Effect.gen(function* () {
          const nav = role("navigation", { name: "Administration" });

          const update = inside(
            nav,
            role("button", { name: "Update available" })
          );

          // The notice stays beside the sections while one is open.
          yield* follow(play, inside(nav, role("link", { name: "Backups" })));
          yield* play
            .expect(role("heading", { name: "Backups", level: 1 }))
            .toExist();

          if (phone) {
            yield* follow(
              play,
              inside(role("main"), role("link", { name: "Administration" }))
            );
          }

          expect(browser.path()).toBe(phone ? "/admin" : "/admin/backups");

          yield* play.click(update);
          const dialog = role("dialog", { name: /Version .* is available/u });
          yield* play
            .expect(
              inside(
                dialog,
                role("heading", { name: "Version 0.5.0 is available" })
              )
            )
            .toExist();
          yield* play
            .expect(
              inside(dialog, text("New mail folders appear after Inbox."))
            )
            .toExist();
          yield* play
            .expect(
              inside(
                dialog,
                text("Restored messages rejoin their original conversations.")
              )
            )
            .toExist();
          yield* play.click(inside(dialog, role("button", { name: "Close" })));
          yield* play.expect(dialog).toBeAbsent();
          yield* play.click(update);
          yield* play.click(
            inside(dialog, role("button", { name: "Dismiss" }))
          );

          const reloaded = yield* browser.reload();
          yield* reloaded.expect(nav).toExist();
          yield* reloaded.expect(update).toBeAbsent();

          // A later release is offered again.
          updates = {
            ok: true,
            checkFailed: false,
            current: "0.4.2",
            latest: "0.5.1",
            releases: [
              {
                version: "0.5.1",
                date: "2026-11-22",
                notes: "### Fixed\n- Improved mail delivery.",
              },
            ],
          };

          const later = yield* browser.reload();
          yield* later.click(update);
          yield* later
            .expect(
              inside(
                dialog,
                role("heading", { name: "Version 0.5.1 is available" })
              )
            )
            .toExist();
        })
    );
  });
}
