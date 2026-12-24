import { expect, test } from "bun:test";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { back, follow, goto, playApp } from "../../testing/play/app.ts";
import { adminApi } from "./admin.fixture.ts";
import { sam } from "./demo.fixture.ts";

const { role } = HtmlLocator;
const { inside, text } = Locator;

test("admin sections have their own paths", () => {
  const { api } = adminApi(sam);

  return playApp({ url: "/admin", api }, (play, browser) =>
    Effect.gen(function* () {
      // /admin and unknown sections open the first section.
      yield* play.expect(role("heading", { name: "Branding" })).toExist();
      expect(browser.path()).toBe("/admin/branding");
      yield* goto("/admin/nope");
      expect(browser.path()).toBe("/admin/branding");

      yield* goto("/admin/teams");
      yield* play.expect(role("heading", { name: "Teams" })).toExist();
      yield* play
        .expect(role("link", { name: "Teams" }))
        .toHaveAttribute("aria-current", "page");
      yield* follow(play, role("link", { name: "Webhooks" }));
      expect(browser.path()).toBe("/admin/webhooks");
      yield* back;
      yield* play.expect(role("heading", { name: "Teams" })).toExist();

      yield* goto("/admin/people/invite");
      yield* play.expect(role("heading", { name: "Invite person" })).toExist();
    })
  );
});

test("webhooks offer only the events this workspace sends", () =>
  playApp({ url: "/admin/webhooks", api: adminApi(sam).api }, (play) =>
    Effect.gen(function* () {
      yield* follow(play, role("link", { name: "Add a webhook" }));
      const events = role("group", { name: "Events" });
      const boxes = inside(events, role("checkbox"));
      yield* play.expect(boxes).toHaveCount(3);
      // Without the mail module there is no mail, nor mailboxes, to report.
      yield* play.expect(inside(events, text("Email received"))).toBeAbsent();
      yield* play.expect(inside(events, text("Mailbox created"))).toBeAbsent();
      yield* play
        .expect(inside(events, role("checkbox", { name: /User joined/u })))
        .toBeChecked();
    })
  ));

test("webhook editor keeps unsaved changes through a failed refresh and retry", () => {
  const { api } = adminApi(sam);

  return playApp({ url: "/admin/webhooks/new", api }, (play) =>
    Effect.gen(function* () {
      const name = role("textbox", { name: "Name" });
      yield* play.type(name, "Operations");

      const failing = api.intercept((sent) =>
        sent.path === "/api/admin/webhooks"
          ? new Response(null, { status: 503 })
          : undefined
      );

      // The tab comes back after the settings went stale: they're refreshed.
      yield* TestClock.adjust("20 seconds");
      yield* TestHost.setVisible(false);
      yield* TestHost.setVisible(true);

      const warning = role("alert");

      yield* play
        .expect(warning)
        .toHaveText(/Could not refresh webhook settings\./u);
      yield* play.expect(name).toHaveValue("Operations");

      failing();
      yield* play.click(inside(warning, role("button", { name: "Retry" })));
      yield* play.expect(warning).toBeAbsent();
      yield* play.expect(name).toHaveValue("Operations");
    })
  );
});

test("a webhook editor closed from the list leaves nothing for Back to reopen", () =>
  playApp({ url: "/admin/teams", api: adminApi(sam).api }, (play, browser) =>
    Effect.gen(function* () {
      const editor = role("dialog");
      yield* follow(play, role("link", { name: "Webhooks" }));
      yield* follow(play, role("link", { name: "Add a webhook" }));
      yield* play.expect(editor).toExist();
      yield* play.click(inside(editor, role("button", { name: "Cancel" })));
      yield* play.expect(editor).toBeAbsent();
      expect(browser.path()).toBe("/admin/webhooks");
      yield* back;
      expect(browser.path()).toBe("/admin/teams");

      // Opened by a link, the list takes its place.
      yield* goto("/admin/webhooks/new");
      yield* play.click(inside(editor, role("button", { name: "Cancel" })));
      expect(browser.path()).toBe("/admin/webhooks");
    })
  ));

test("backups say when their status can't be loaded, and retry", () => {
  const { api } = adminApi(sam);

  api.answer({
    adminWorkspace: {
      backups: () => ({
        ok: true,
        enabled: false,
        keepDays: null,
        keepWeeks: null,
        latest: null,
      }),
    },
  });

  const failing = api.intercept((sent) =>
    sent.path === "/api/admin/backups" ? "network" : undefined
  );

  return playApp({ url: "/admin/backups", api }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(text("Couldn't load the backup status")).toExist();
      yield* play.expect(text("Backups are off")).toBeAbsent();

      failing();
      yield* play.click(role("button", { name: "Retry" }));
      yield* play.expect(text("Couldn't load the backup status")).toBeAbsent();
      yield* play.expect(text("Backups are off")).toExist();
    })
  );
});

test("connected apps stays usable when the directory fails", () => {
  const { api } = adminApi(sam);

  api.answer({
    adminWorkspace: {
      mcpClients: () => ({
        ok: true,
        allowSelfRegistration: true,
        clients: [],
      }),
    },
  });
  api.intercept((sent) =>
    sent.path === "/api/admin/state"
      ? new Response(null, { status: 503 })
      : undefined
  );

  return playApp({ url: "/admin/people", api }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(text("Couldn't load people")).toExist();
      yield* play
        .expect(
          text(
            "Couldn't reach the workspace. Check your connection and try again."
          )
        )
        .toExist();
      const failed = api.requests("GET", "/api/admin/state").length;

      yield* follow(
        play,
        inside(
          role("navigation", { name: "Administration" }),
          role("link", { name: "Connected apps" })
        )
      );
      yield* play
        .expect(role("switch", { name: /Apps may register themselves/u }))
        .toBeDisabled(false);
      expect(api.requests("GET", "/api/admin/state")).toHaveLength(failed);
    })
  );
});
