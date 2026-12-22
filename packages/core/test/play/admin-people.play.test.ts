import { expect, test } from "bun:test";

import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { back, follow, goto, playApp } from "../../testing/play/app.ts";
import { adminApi } from "./admin.fixture.ts";
import { kate, sam } from "./demo.fixture.ts";

const { role } = HtmlLocator;
const { attr, inside, text } = Locator;

test("admin can edit an existing user and create recovery", () => {
  const { api } = adminApi(sam);

  api.answer({ account: { apps: () => ({ ok: true, apps: [] }) } });

  return playApp({ url: "/", api }, (play, browser) =>
    Effect.gen(function* () {
      yield* follow(
        play,
        inside(role("main"), role("link", { name: /Account and settings/u }))
      );
      yield* follow(
        play,
        inside(
          role("navigation", { name: "Settings" }),
          role("link", { name: "Administration" })
        )
      );
      yield* follow(play, role("link", { name: "People" }));
      yield* play.expect(role("button", { name: "Invite person" })).toExist();
      yield* play.expect(role("link", { name: "Invite person" })).toBeAbsent();
      yield* play.expect(role("link", { name: "Mailboxes" })).toBeAbsent();
      yield* follow(play, role("link", { name: "Teams" }));
      yield* follow(play, role("link", { name: /Customer care/u }));
      yield* play.expect(role("heading", { name: "Customer care" })).toExist();
      yield* play.expect(text("Answers customer mail.")).toExist();
      yield* follow(play, role("link", { name: "Back to list" }));
      yield* follow(play, role("link", { name: "People" }));
      yield* play.type(role("searchbox", { name: "Search people" }), "sam");
      yield* play
        .expect(role("link", { name: "Manage Kate Morgan" }))
        .toBeAbsent();
      // The search is the URL's: Back from a person shows it again.
      expect(browser.url()).toBe("/admin/people?q=sam");
      yield* follow(play, role("link", { name: "Manage Sam Brooks" }));
      yield* play.expect(text("sam@demo.example")).toExist();
      expect(browser.path()).toBe("/admin/people/usr_demo_admin");
      yield* back;
      yield* play
        .expect(role("searchbox", { name: "Search people" }))
        .toHaveValue("sam");
      yield* play
        .expect(role("link", { name: "Manage Kate Morgan" }))
        .toBeAbsent();

      // Invite person has an address of its own: Back closes it.
      yield* play.click(role("button", { name: "Invite person" }));
      yield* play.expect(role("dialog", { name: "Invite person" })).toExist();
      expect(browser.path()).toBe("/admin/people/invite");
      yield* back;
      yield* play
        .expect(role("dialog", { name: "Invite person" }))
        .toBeAbsent();
      expect(browser.url()).toBe("/admin/people?q=sam");
      yield* follow(play, role("link", { name: "Manage Sam Brooks" }));
      yield* follow(play, role("link", { name: "Back to list" }));
      yield* follow(play, role("link", { name: "Manage Kate Morgan" }));
      yield* play.expect(role("heading", { name: "Person" })).toExist();
      yield* play
        .expect(role("button", { name: "Edit Kate Morgan" }))
        .toExist();

      // Saving teams refreshes the directory while a permission is changed and not saved.
      const grant = role("checkbox", { name: /Manage teams/u });
      yield* play.expect(grant).toBeChecked(false);
      yield* play.click(grant);

      const failing = api.intercept((sent) =>
        sent.path === "/api/admin/state"
          ? new Response(null, { status: 503 })
          : undefined
      );

      const careTeam = role("checkbox", { name: /Customer care/u });
      yield* play.expect(careTeam).toBeChecked(true);
      yield* play.click(careTeam);
      yield* play.click(role("button", { name: "Save teams" }));
      yield* play.expect(text("Teams updated")).toExist();

      const warning = Locator.and(
        role("alert"),
        Locator.not(role("alert", { name: /Teams updated/u }))
      );

      yield* play
        .expect(warning)
        .toHaveText(/Couldn’t refresh the directory\./u);
      yield* play.expect(role("heading", { name: "Person" })).toExist();
      yield* play.expect(grant).toBeChecked(true);
      failing();
      yield* play.click(inside(warning, role("button", { name: "Retry" })));
      yield* play.expect(warning).toBeAbsent();
      yield* play.expect(grant).toBeChecked(true);
      yield* play.expect(careTeam).toBeChecked(false);
      yield* play.click(careTeam);
      yield* play.click(role("button", { name: "Save teams" }));
      yield* play.expect(careTeam).toBeChecked(true);
      expect(
        api.bodies("PATCH", "/api/admin/teams/person/usr_demo_member")
      ).toEqual([
        { add: [], remove: ["team_demo_support"] },
        { add: ["team_demo_support"], remove: [] },
      ]);

      yield* play.click(role("button", { name: "Recovery link" }));
      yield* play
        .expect(Locator.and(role("textbox"), attr("readonly")))
        .toHaveValue("http://workspace.test/recover/token1");
      // The one-time link isn't kept in history.
      yield* back;
      yield* back;
      yield* play.expect(role("button", { name: "Edit Sam Brooks" })).toExist();
      yield* play
        .expect(Locator.and(role("textbox"), attr("readonly")))
        .toBeAbsent();
    })
  );
});

test("saving permissions keeps what another admin granted meanwhile", () => {
  const { api, directory } = adminApi(sam);

  return playApp({ url: "/admin/people/usr_demo_member", api }, (play) =>
    Effect.gen(function* () {
      const people = role("checkbox", { name: /Manage people/u });
      const teams = role("checkbox", { name: /Manage teams/u });

      yield* play.click(teams);

      // Saving her name leaves the unsaved permission as it is.
      yield* play.click(role("button", { name: "Edit Kate Morgan" }));
      yield* play.type(role("textbox", { name: "Name" }), "Kate Morgan-Ortiz");
      yield* play.click(
        inside(role("dialog"), role("button", { name: "Save changes" }))
      );
      yield* play.expect(text("Changes saved")).toExist();
      yield* play.expect(teams).toBeChecked(true);

      // Another admin lets her manage people; saving teams here shows it.
      directory.users = directory.users.map((user) =>
        user.id === "usr_demo_member"
          ? { ...user, permissions: ["manage_people"] }
          : user
      );
      yield* play.click(role("checkbox", { name: /Customer care/u }));
      yield* play.click(role("button", { name: "Save teams" }));
      yield* play.expect(people).toBeChecked(true);
      yield* play.expect(teams).toBeChecked(true);

      yield* play.click(role("button", { name: "Save permissions" }));
      yield* play.expect(text("Permissions updated")).toExist();
      expect(api.bodies("PATCH", "/api/admin/users/usr_demo_member")).toEqual([
        { name: "Kate Morgan-Ortiz" },
        { permissions: ["manage_people", "manage_teams"] },
      ]);
    })
  );
});

/** Someone just invited, with nothing granted yet. */
const invited = (id: string, name: string) => ({
  id,
  name,
  avatarId: null,
  role: "member" as const,
  status: "invited" as const,
  permissions: [],
  createdAt: "2026-12-09T10:00:00.000Z",
  email: `${id}@demo.example`,
});

test("demoting a person shows the grants left after promotion", () => {
  const { api, directory } = adminApi(sam);

  directory.users.push(invited("usr_roles", "Role changes"));

  return playApp({ url: "/admin/people/usr_roles", api }, (play) =>
    Effect.gen(function* () {
      const teams = role("checkbox", { name: /Manage teams/u });
      const admin = role("switch", { name: /Administrator/u });
      const save = role("button", { name: "Save permissions" });
      const newLink = role("button", { name: "New invitation link" });
      const copy = role("button", { name: "Copy invitation link" });

      const savePermissions = Effect.gen(function* () {
        yield* play.click(save);
        yield* play.expect(save).toBeDisabled();
      });

      yield* play.click(newLink);
      yield* play.expect(copy).toExist();
      yield* play.click(teams);
      yield* savePermissions;
      yield* play.expect(copy).toBeAbsent();
      yield* play
        .expect(text("Permissions updated. Create a new invitation link."))
        .toExist();
      yield* play.click(admin);
      yield* savePermissions;
      yield* play.click(admin);
      yield* play.expect(teams).toBeChecked(false);
      yield* savePermissions;
      expect(api.bodies("PATCH", "/api/admin/users/usr_roles")).toEqual([
        { permissions: ["manage_teams"] },
        { role: "admin", permissions: [] },
        { role: "member" },
      ]);
      yield* play.expect(teams).toBeChecked(false);

      yield* play.click(newLink);
      yield* play.expect(copy).toExist();
      yield* play.click(role("button", { name: "Revoke invitation" }));
      yield* play.click(
        inside(
          role("alertdialog"),
          role("button", { name: "Revoke invitation" })
        )
      );
      // Revoked, the account is disabled: a link needs it enabled first.
      yield* play
        .expect(role("button", { name: "Enable account for recovery" }))
        .toExist();
      yield* play.expect(copy).toBeAbsent();
    })
  );
});

test("a disabled person can be deleted after a confirmation", () => {
  const { api, directory } = adminApi(sam);

  directory.users.push(invited("usr_leaving", "Leaving soon"));

  return playApp({ url: "/admin/people/usr_leaving", api }, (play, browser) =>
    Effect.gen(function* () {
      const deletePerson = role("button", { name: "Delete person" });
      yield* play.expect(deletePerson).toBeAbsent();

      yield* play.click(role("button", { name: "Revoke invitation" }));
      yield* play.click(
        inside(
          role("alertdialog"),
          role("button", { name: "Revoke invitation" })
        )
      );

      yield* play.click(deletePerson);
      const confirmation = role("alertdialog");
      yield* play.expect(confirmation).toHaveText(/can't be restored/u);
      yield* play.click(
        inside(confirmation, role("button", { name: "Delete person" }))
      );

      expect(browser.path()).toBe("/admin/people");
      yield* play.expect(text("Person deleted")).toExist();
      yield* play.expect(text("Leaving soon")).toBeAbsent();
    })
  );
});

test("a people manager sees who only an administrator can manage", () => {
  const manager = { ...kate, permissions: ["manage_people"] };
  const { api, directory } = adminApi(manager);

  directory.users = directory.users.map((user) =>
    user.id === manager.id ? { ...user, permissions: ["manage_people"] } : user
  );

  return playApp({ url: "/admin", api }, (play, browser) =>
    Effect.gen(function* () {
      expect(browser.path()).toBe("/admin/people");
      yield* goto("/admin/people/usr_demo_admin");
      yield* play
        .expect(text("Only an administrator can manage this person"))
        .toExist();
      yield* play
        .expect(role("button", { name: "Recovery link" }))
        .toBeAbsent();
      yield* play.expect(role("button", { name: /^Edit /u })).toBeAbsent();
      // A person with no more permissions than hers is hers to manage.
      yield* goto("/admin/people/usr_demo_invited");
      yield* play.expect(role("button", { name: /^Edit /u })).toExist();
    })
  );
});

test("an administrator revokes the app password of a member's lost phone", () => {
  const { api } = adminApi(sam);

  let passwords = [
    {
      id: "apw_phone",
      name: "Kate's iPhone",
      resources: [{ path: "/caldav", name: "Calendar (CalDAV)" }],
      createdAt: "2026-12-01T10:00:00.000Z",
      lastUsedAt: null,
    },
  ];

  api.answer({
    adminPeople: {
      userAppPasswords: ({ params }) => ({
        ok: true,
        passwords: params.userId === kate.id ? passwords : [],
      }),
      revokeUserAppPassword: ({ params }) => {
        passwords = passwords.filter((item) => item.id !== params.id);

        return { ok: true };
      },
    },
  });

  return playApp({ url: `/admin/people/${kate.id}`, api }, (play) =>
    Effect.gen(function* () {
      const card = role("region", { name: "App passwords" });
      yield* play.expect(inside(card, text("Kate's iPhone"))).toExist();
      yield* play
        .expect(inside(card, text("Calendar (CalDAV). Never used")))
        .toExist();

      yield* play.click(role("button", { name: "Revoke Kate's iPhone" }));
      const confirmation = role("alertdialog");
      yield* play.expect(confirmation).toHaveText(/needs a new app password/u);
      yield* play.click(
        inside(confirmation, role("button", { name: "Revoke" }))
      );

      yield* play.expect(text("Kate's iPhone signed out")).toExist();
      // None left: the card goes.
      yield* play.expect(card).toBeAbsent();
      expect(
        api.requests(
          "DELETE",
          `/api/admin/users/${kate.id}/app-passwords/apw_phone`
        )
      ).toHaveLength(1);
    })
  );
});

test("closing a dialog a link opened stays on its page, after Back closed another one", () => {
  const { api } = adminApi(sam);

  return playApp({ url: `/admin/people/${kate.id}`, api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: "Edit Kate Morgan" }));
      yield* play
        .expect(role("dialog", { name: "Edit Kate Morgan" }))
        .toExist();
      yield* back;
      yield* play
        .expect(role("dialog", { name: "Edit Kate Morgan" }))
        .toBeAbsent();

      // A link to another person's Edit takes the entry Edit had.
      yield* goto(`/admin/people/${sam.id}?dialog=edit`);
      const dialog = role("dialog", { name: "Edit Sam Brooks" });
      yield* play.expect(dialog).toExist();
      yield* play.click(inside(dialog, role("button", { name: "Cancel" })));
      yield* play.expect(dialog).toBeAbsent();
      expect(browser.url()).toBe(`/admin/people/${sam.id}`);
      yield* play.expect(role("button", { name: "Edit Sam Brooks" })).toExist();
    })
  );
});
