import { expect, test } from "bun:test";

import { Deferred, Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import type { AdminOidcClient } from "../../shared/api/groups/admin-people.ts";
import { back, follow, goto, playApp } from "../../testing/play/app.ts";
import { adminApi, stateOf, team } from "./admin.fixture.ts";
import { kate, sam } from "./demo.fixture.ts";

const { role } = HtmlLocator;
const { inside, text } = Locator;

const directLinkApp: AdminOidcClient = {
  id: "oidc_direct",
  name: "Direct-link application",
  clientType: "public",
  redirectUris: ["https://direct.example.test/callback"],
  postLogoutRedirectUris: [],
  backchannelLogoutUri: null,
  allowedOrigins: [],
  allowedScopes: ["openid"],
  trusted: true,
  enabled: true,
  requirePkce: true,
  managedBy: null,
  lastUsedAt: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  accessTeams: [{ teamId: "team_everyone", sentAs: null }],
  provisioning: null,
};

test("direct admin links select loaded SSO and team records", () => {
  const { api, directory } = adminApi(sam);

  directory.teams.push(
    team("team_direct", "Direct-link team", ["usr_demo_admin"])
  );
  api.answer({
    adminPeople: {
      state: () => ({
        ...stateOf(directory, sam),
        oidcClients: [directLinkApp],
      }),
    },
  });

  return playApp({ url: "/admin/sso-applications/oidc_direct", api }, (play) =>
    Effect.gen(function* () {
      yield* play
        .expect(role("heading", { name: "Direct-link application" }))
        .toExist();
      yield* play.expect(role("link", { name: "Back to Apps" })).toExist();
      yield* goto("/admin/teams/team_direct");
      yield* play
        .expect(role("heading", { name: "Direct-link team" }))
        .toExist();
      yield* play.expect(role("link", { name: "Back to list" })).toExist();
    })
  );
});

test("a teams manager is offered only the people they may manage", () => {
  const manager = { ...kate, permissions: ["manage_teams"] };
  const { api, directory } = adminApi(manager);

  directory.users = directory.users.map((user) =>
    user.id === manager.id ? { ...user, permissions: ["manage_teams"] } : user
  );
  directory.teams.push(team("team_ops", "Operations", [sam.id, manager.id]));

  return playApp({ url: "/admin/teams/team_ops", api }, (play) =>
    Effect.gen(function* () {
      const members = role("region", { name: "Members" });

      yield* play
        .expect(
          inside(members, role("button", { name: `Remove ${kate.name}` }))
        )
        .toExist();
      // An administrator is on the team, but not theirs to change.
      yield* play.expect(inside(members, text(sam.name))).toExist();
      yield* play
        .expect(inside(members, role("button", { name: `Remove ${sam.name}` })))
        .toBeAbsent();
    })
  );
});

test("saving a team keeps a person someone else added meanwhile", () => {
  const { api, directory } = adminApi(sam);

  directory.teams.push(
    team("team_concurrent", "Concurrent edits", ["usr_demo_admin"])
  );

  return playApp({ url: "/admin/teams/team_concurrent", api }, (play) =>
    Effect.gen(function* () {
      yield* play
        .expect(role("heading", { name: "Concurrent edits" }))
        .toExist();

      // Another administrator adds someone from that person's page while
      // this one has the team open.
      directory.teams = directory.teams.map((item) =>
        item.id === "team_concurrent"
          ? {
              ...item,
              members: [
                ...item.members,
                { userId: "usr_demo_member", permissions: [] },
              ],
            }
          : item
      );

      yield* play.click(role("button", { name: "Edit" }));
      yield* play.type(HtmlLocator.label("Description"), "Edited meanwhile");
      yield* play.click(role("button", { name: "Save team" }));
      yield* play.expect(text("Team updated")).toExist();

      // Only the description is sent, so the server keeps the new member.
      expect(api.bodies("PATCH", "/api/admin/teams/team_concurrent")).toEqual([
        { description: "Edited meanwhile" },
      ]);

      const saved = directory.teams.find(
        (item) => item.id === "team_concurrent"
      );

      expect(saved?.description).toBe("Edited meanwhile");
      expect(saved?.members.map((member) => member.userId).toSorted()).toEqual([
        "usr_demo_admin",
        "usr_demo_member",
      ]);
    })
  );
});

test("a team's save sends only this admin's change and leaves the form clean", () => {
  const { api, directory } = adminApi(sam);

  directory.teams.push(
    team("team_meanwhile", "Members meanwhile", [
      "usr_demo_admin",
      "usr_demo_member",
    ])
  );

  const path = "/api/admin/teams/team_meanwhile";

  return playApp({ url: "/admin/teams/team_meanwhile", api }, (play) =>
    Effect.gen(function* () {
      const list = role("list", { name: "Team members" });
      const rows = inside(list, role("listitem"));
      yield* play.expect(rows).toHaveCount(2);

      // This admin takes Kate off the team: that removal alone is sent.
      yield* play.click(
        inside(list, role("button", { name: "Remove Kate Morgan" }))
      );
      expect(api.bodies("PATCH", path)).toEqual([
        { members: { removed: ["usr_demo_member"] } },
      ]);
      yield* play.expect(text("Removed from the team")).toExist();
      yield* play.expect(rows).toHaveCount(1);

      // Meanwhile another removes this admin from the team and adds Alex.
      directory.teams = directory.teams.map((item) =>
        item.id === "team_meanwhile"
          ? {
              ...item,
              members: [{ userId: "usr_demo_invited", permissions: [] }],
            }
          : item
      );

      // Editing the team sends only what this admin changed, not the members.
      yield* play.click(role("button", { name: "Edit" }));
      const dialog = role("dialog", { name: /^Edit /u });
      yield* play.type(
        inside(dialog, HtmlLocator.label("Description")),
        "Changed"
      );
      yield* play.click(inside(dialog, role("button", { name: "Save team" })));
      expect(api.bodies("PATCH", path).at(-1)).toEqual({
        description: "Changed",
      });
      yield* play.expect(text("Team updated")).toExist();
      yield* play.expect(dialog).toBeAbsent();
      expect(
        directory.teams.find((item) => item.id === "team_meanwhile")?.members
      ).toEqual([{ userId: "usr_demo_invited", permissions: [] }]);

      // Saved, the form opens again with what was saved.
      yield* play.click(role("button", { name: "Edit" }));
      yield* play
        .expect(inside(dialog, HtmlLocator.label("Description")))
        .toHaveValue("Changed");
    })
  );
});

test("finishing a team save keeps the administrator on the page they opened", () => {
  const { api } = adminApi(sam);
  const released = Deferred.makeUnsafe<boolean>();

  // The save is on its way until the test lets it through.
  api.intercept((sent) =>
    sent.method === "PATCH" &&
    sent.path === "/api/admin/teams/team_demo_support"
      ? Effect.as(Deferred.await(released), undefined)
      : undefined
  );

  return playApp({ url: "/admin/teams", api }, (play, browser) =>
    Effect.gen(function* () {
      yield* follow(play, role("link", { name: /Customer care/u }));
      yield* play.expect(role("heading", { name: "Customer care" })).toExist();
      yield* play.click(role("button", { name: "Edit" }));
      yield* play.type(
        HtmlLocator.label("Description"),
        "Updated during navigation"
      );
      yield* play.click(role("button", { name: "Save team" }));

      // The administrator goes back to the list while the save is on its
      // way: Back closes Edit (`?dialog=edit`), Back again leaves the team.
      expect(browser.url()).toBe("/admin/teams/team_demo_support?dialog=edit");
      yield* back;
      expect(browser.url()).toBe("/admin/teams/team_demo_support");
      yield* back;
      expect(browser.path()).toBe("/admin/teams");
      yield* Deferred.succeed(released, true);
      yield* TestHost.settle;

      yield* play.expect(text("Team updated")).toExist();
      yield* play.expect(role("heading", { name: "Teams" })).toExist();
      expect(browser.path()).toBe("/admin/teams");
    })
  );
});

test("a team saved for everyone lists no members once it is not", () => {
  const { api, directory } = adminApi(sam);

  directory.teams.push(
    team("team_open", "Open to all for a while", [
      "usr_demo_admin",
      "usr_demo_member",
    ])
  );

  return playApp({ url: "/admin/teams/team_open", api }, (play) =>
    Effect.gen(function* () {
      const rows = inside(
        role("list", { name: "Team members" }),
        role("listitem")
      );

      yield* play.expect(rows).toHaveCount(2);

      const edit = role("button", { name: "Edit" });
      const dialog = role("dialog", { name: /^Edit /u });

      const everyone = inside(
        dialog,
        role("switch", { name: /Everyone in the workspace/u })
      );

      const save = inside(dialog, role("button", { name: "Save team" }));

      // Saved for everyone, the team keeps no member rows.
      yield* play.click(edit);
      yield* play.click(everyone);
      yield* play.click(save);
      yield* play.expect(text("Team updated")).toExist();
      yield* play.expect(dialog).toBeAbsent();
      yield* play.expect(rows).toHaveCount(0);

      // Turned back, the page shows the team as the server has it: no one on it.
      yield* play.click(edit);
      yield* play.expect(everyone).toBeChecked();
      yield* play.click(everyone);
      yield* play.click(save);
      yield* play.expect(dialog).toBeAbsent();
      yield* play.expect(text("No members yet")).toExist();
      expect(
        directory.teams.find((item) => item.id === "team_open")?.members
      ).toEqual([]);
      yield* play.expect(rows).toHaveCount(0);
    })
  );
});

test("a link opens Edit team filled in, and Back closes it", () => {
  const { api } = adminApi(sam);
  const dialog = role("dialog", { name: "Edit Customer care" });

  return playApp(
    { url: "/admin/teams/team_demo_support?dialog=edit", api },
    (play, browser) =>
      Effect.gen(function* () {
        yield* play.expect(dialog).toExist();
        yield* play
          .expect(HtmlLocator.label("Name"))
          .toHaveValue("Customer care");

        // Closing is a step of its own; Edit opens again as a step too.
        yield* play.click(role("button", { name: "Cancel" }));
        yield* play.expect(dialog).toBeAbsent();
        expect(browser.url()).toBe("/admin/teams/team_demo_support");
        yield* play.click(role("button", { name: "Edit" }));
        yield* play.expect(dialog).toExist();
        yield* back;
        yield* play.expect(dialog).toBeAbsent();
      })
  );
});

test("Back after Edit team closes leaves the team, not into Edit again", () => {
  const { api } = adminApi(sam);
  const dialog = role("dialog", { name: "Edit Customer care" });
  const heading = role("heading", { name: "Customer care" });

  return playApp({ url: "/admin/teams", api }, (play, browser) =>
    Effect.gen(function* () {
      yield* goto("/admin/teams/team_demo_support");
      yield* play.expect(heading).toExist();

      // Saved: closing went Back to the page, so Back leaves it.
      yield* play.click(role("button", { name: "Edit" }));
      yield* play.type(
        inside(dialog, HtmlLocator.label("Description")),
        "Changed"
      );
      yield* play.click(inside(dialog, role("button", { name: "Save team" })));
      yield* play.expect(dialog).toBeAbsent();
      expect(browser.url()).toBe("/admin/teams/team_demo_support");
      yield* back;
      expect(browser.url()).toBe("/admin/teams");
      yield* play.expect(dialog).toBeAbsent();

      // Cancelled, the same.
      yield* goto("/admin/teams/team_demo_support");
      yield* play.click(role("button", { name: "Edit" }));
      yield* play.click(inside(dialog, role("button", { name: "Cancel" })));
      yield* play.expect(dialog).toBeAbsent();
      yield* back;
      expect(browser.url()).toBe("/admin/teams");
    })
  );
});

test("a taken handle is refused under its field, for a new team and an edited one", () => {
  const { api } = adminApi(sam);
  const taken = "Team handle is already in use";

  const refusal = () => ({
    ok: false as const,
    error: { code: "CONFLICT" as const, message: taken },
  });

  api.answer({ adminTeams: { createTeam: refusal, updateTeam: refusal } });

  return playApp({ url: "/admin/teams", api }, (play, browser) =>
    Effect.gen(function* () {
      const handle = HtmlLocator.label("Handle", { exact: false });

      yield* play.click(role("button", { name: "New team" }));
      yield* play.type(HtmlLocator.label("Name"), "Customer care");
      yield* play.click(role("button", { name: "Create team" }));
      yield* play.expect(text(taken)).toExist();
      yield* play.expect(handle).toHaveAttribute("aria-invalid", "true");

      yield* goto("/admin/teams/team_demo_support?dialog=edit");
      yield* play.expect(text(taken)).toBeAbsent();
      yield* play.type(handle, "workspace");
      yield* play.click(role("button", { name: "Save team" }));
      yield* play.expect(text(taken)).toExist();
      yield* play.expect(handle).toHaveAttribute("aria-invalid", "true");
      expect(browser.url()).toBe("/admin/teams/team_demo_support?dialog=edit");
    })
  );
});
