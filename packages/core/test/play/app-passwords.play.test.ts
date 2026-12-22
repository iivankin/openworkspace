import { expect, test } from "bun:test";

import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import type { AppPassword } from "../../shared/api/groups/account.ts";
import { playApp } from "../../testing/play/app.ts";
import { demoApi, sam } from "./demo.fixture.ts";

const { role, label } = HtmlLocator;
const { inside, text } = Locator;

const caldav = { path: "/caldav", name: "Calendar (CalDAV)" };

test("Settings → App passwords makes one, shows it once with what to type beside it, and revokes it", () => {
  let passwords: AppPassword[] = [];
  let refuse = true;

  const api = demoApi(sam, {
    account: {
      appPasswords: () => ({
        ok: true,
        passwords,
        resources: [caldav],
        username: "sam@example.test",
      }),
      createAppPassword: ({ payload }) => {
        if (refuse) {
          return {
            ok: false,
            error: {
              code: "BAD_REQUEST",
              message:
                "You can have at most 25 app passwords. Revoke one you don't use.",
            },
          };
        }

        passwords = [
          {
            id: "apw_1",
            name: payload.name,
            resources: [caldav],
            createdAt: "1970-01-01T00:00:00.000Z",
            lastUsedAt: null,
          },
        ];

        return { ok: true, id: "apw_1", password: "abcd-efgh-ijkl-mnop" };
      },
      revokeAppPassword: ({ params }) => {
        passwords = passwords.filter((item) => item.id !== params.id);

        return { ok: true };
      },
    },
  });

  return playApp({ url: "/settings/app-passwords", api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.expect(role("heading", { name: "App passwords" })).toExist();
      yield* play.expect(text("No app passwords")).toExist();

      yield* play.click(role("button", { name: "Create an app password" }));
      expect(browser.url()).toContain("dialog=new");
      const dialog = role("dialog", { name: "New app password" });
      yield* play.expect(dialog).toExist();

      // A name is needed, and what it may use starts chosen.
      const calendar = inside(dialog, role("checkbox", { name: /CalDAV/u }));
      yield* play.expect(calendar).toBeChecked();
      yield* play.click(
        inside(dialog, role("button", { name: "Create password" }))
      );
      yield* play
        .expect(inside(dialog, text("Name the app, such as “iPhone Calendar”")))
        .toExist();
      expect(api.requests("POST", "/api/auth/app-passwords")).toHaveLength(0);

      // Nothing chosen isn't a password either.
      yield* play.type(inside(dialog, label("Name")), "iPhone Calendar");
      yield* play.click(calendar);
      yield* play.click(
        inside(dialog, role("button", { name: "Create password" }))
      );
      yield* play
        .expect(inside(dialog, text("Choose what the app may use")))
        .toExist();
      yield* play.click(calendar);

      // The server's refusal keeps the form.
      yield* play.click(
        inside(dialog, role("button", { name: "Create password" }))
      );
      yield* play
        .expect(
          inside(
            dialog,
            text(
              "You can have at most 25 app passwords. Revoke one you don't use."
            )
          )
        )
        .toExist();

      refuse = false;
      yield* play.click(
        inside(dialog, role("button", { name: "Create password" }))
      );
      expect(api.bodies("POST", "/api/auth/app-passwords").at(-1)).toEqual({
        name: "iPhone Calendar",
        resources: ["/caldav"],
      });

      // Shown once, with the server and user name to type beside it.
      const secret = role("dialog", { name: "Copy the app password" });
      yield* play.expect(secret).toExist();
      yield* play.expect(dialog).toBeAbsent();
      yield* play.expect(inside(secret, text("abcd-efgh-ijkl-mnop"))).toExist();
      yield* play.expect(inside(secret, text("workspace.test"))).toExist();
      yield* play.expect(inside(secret, text("sam@example.test"))).toExist();
      yield* play
        .expect(inside(secret, role("button", { name: "Copy user name" })))
        .toExist();
      yield* play.click(inside(secret, role("button", { name: "Done" })));
      yield* play.expect(secret).toBeAbsent();
      yield* play.expect(text("abcd-efgh-ijkl-mnop")).toBeAbsent();

      const row = inside(
        role("list", { name: "App passwords" }),
        role("listitem", { name: "iPhone Calendar" })
      );

      yield* play.expect(row).toHaveText(/Calendar \(CalDAV\)/u);
      yield* play.expect(row).toHaveText(/not used yet/u);

      yield* play.click(
        inside(row, role("button", { name: "Revoke iPhone Calendar" }))
      );
      const confirm = role("alertdialog");
      yield* play.expect(confirm).toHaveText(/The app is signed out at once/u);
      yield* play.click(inside(confirm, role("button", { name: "Revoke" })));
      expect(
        api.requests("DELETE", "/api/auth/app-passwords/apw_1")
      ).toHaveLength(1);
      yield* play.expect(text("iPhone Calendar signed out")).toExist();
      yield* play.expect(text("No app passwords")).toExist();
    })
  );
});

test("Settings → App passwords says so when nothing in the workspace takes them", () =>
  playApp(
    {
      url: "/settings/app-passwords",
      api: demoApi(sam, {
        account: {
          appPasswords: () => ({
            ok: true,
            passwords: [],
            resources: [],
            username: "sam@example.test",
          }),
        },
      }),
    },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(text("Nothing here takes app passwords")).toExist();
        yield* play
          .expect(role("button", { name: "Create an app password" }))
          .toHaveCount(0);
      })
  ));

test("Settings → App passwords opened at the new-password form from a link has everything chosen", () =>
  playApp(
    {
      url: "/settings/app-passwords?dialog=new",
      api: demoApi(sam, {
        account: {
          appPasswords: () => ({
            ok: true,
            passwords: [],
            resources: [caldav],
            username: "sam@example.test",
          }),
        },
      }),
    },
    (play) =>
      Effect.gen(function* () {
        const dialog = role("dialog", { name: "New app password" });
        yield* play.expect(dialog).toExist();
        yield* play
          .expect(inside(dialog, role("checkbox", { name: /CalDAV/u })))
          .toBeChecked();
      })
  ));
