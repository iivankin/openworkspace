/** Mail's address editors, in a team's page under Administration → Teams. */
import { expect, test } from "bun:test";

import {
  demoDirectory,
  noWebhooks,
  stateOf,
  team,
  upToDate,
} from "@open-workspace/core/testing/play/admin";
import { back, goto, playApp } from "@open-workspace/core/testing/play/app";
import { domain, kate, sam } from "@open-workspace/core/testing/play/demo";
import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import type { AdminAddress } from "../../shared/api/groups/mail-admin.ts";
import { FakeMail, mailApi } from "./mail.fixture.ts";

const { role, label } = HtmlLocator;
const { inside, text } = Locator;

/** What a person's page asks for beside their addresses. */
const noSessions = {
  userSessions: () => ({ ok: true as const, sessions: [] }),
  userAppPasswords: () => ({ ok: true as const, passwords: [] }),
};

/** A person's inbox as the server lists it. */
function personal(id: string, handle: string, ownerUserId: string) {
  const address: AdminAddress = {
    id,
    address: `${handle}@${domain}`,
    displayName: handle,
    ownerUserId,
    teamId: null,
    delivery: "inbox",
    listPosting: "workspace",
    isPrimary: false,
    aliasOf: null,
    forwardTo: null,
    catchAll: false,
    icon: null,
    color: null,
    domain,
    createdByUserId: sam.id,
    createdAt: "2026-12-10T09:00:00.000Z",
    updatedAt: "2026-12-10T09:00:00.000Z",
    kind: "personal",
  };

  return address;
}

test("saving an address sends only the display name, so another admin's list posting change is kept", () => {
  const directory = demoDirectory();
  const handle = "list-news";
  directory.teams.push(team("team_meanwhile", "Address meanwhile", [sam.id]));

  let address: AdminAddress = {
    id: "mbx_list",
    address: `${handle}@${domain}`,
    displayName: "Announcements",
    ownerUserId: null,
    teamId: "team_meanwhile",
    delivery: "list",
    listPosting: "workspace",
    isPrimary: false,
    aliasOf: null,
    forwardTo: null,
    catchAll: false,
    icon: null,
    color: null,
    domain,
    createdByUserId: sam.id,
    createdAt: "2026-12-10T09:00:00.000Z",
    updatedAt: "2026-12-10T09:00:00.000Z",
    kind: "shared",
  };

  const api = mailApi(sam, new FakeMail().fakes());

  api.answer({
    adminPeople: { state: () => stateOf(directory, sam) },
    adminWorkspace: { updates: () => upToDate },
    adminWebhooks: { list: () => noWebhooks },
    mailAdmin: {
      addresses: () => ({
        ok: true,
        mailboxes: [address],
        domains: [domain],
        unlistedDomains: [],
      }),
      updateAddress: ({ payload }) => {
        address = { ...address, ...payload };

        return { ok: true };
      },
    },
  });

  const editor = role("dialog", { name: `Edit ${handle}@${domain}` });

  return playApp({ url: "/admin/teams/team_meanwhile", api }, (play, browser) =>
    Effect.gen(function* () {
      // The address shows its facts; Edit address opens its editor, an
      // entry of its own (`?dialog=`): Back closes it.
      yield* play.click(role("button", { name: new RegExp(handle, "u") }));
      yield* play.click(role("button", { name: "Edit address" }));
      expect(browser.url()).toBe(
        "/admin/teams/team_meanwhile?dialog=address%3Ambx_list"
      );
      yield* play.expect(editor).toExist();
      yield* back;
      yield* play.expect(editor).toBeAbsent();
      yield* play.click(role("button", { name: "Edit address" }));
      yield* play
        .expect(inside(editor, label("Display name")))
        .toHaveValue("Announcements");

      // Another administrator lets only the team's members write to the list.
      address = { ...address, listPosting: "members" };

      // Forms say what's wrong when saved: a forward needs a destination.
      yield* play.click(inside(editor, role("radio", { name: /^Forward/u })));
      yield* play.click(
        inside(editor, role("button", { name: "Save address" }))
      );
      yield* play
        .expect(inside(editor, text("Add an address to forward to")))
        .toExist();
      yield* play.click(
        inside(editor, role("radio", { name: /^Mailing list/u }))
      );
      yield* play
        .expect(inside(editor, text("Add an address to forward to")))
        .toBeAbsent();

      // This one renames it, and saves only that.
      yield* play.type(inside(editor, label("Display name")), "Team news");
      yield* play.click(
        inside(editor, role("button", { name: "Save address" }))
      );
      expect(api.bodies("PATCH", "/api/admin/mailboxes/mbx_list")).toEqual([
        { displayName: "Team news" },
      ]);
      yield* play.expect(text("Address updated")).toExist();
      expect(address).toMatchObject({
        displayName: "Team news",
        listPosting: "members",
      });
    })
  );
});

test("a team inbox takes an emoji and a colour, and saves only those", () => {
  const directory = demoDirectory();
  directory.teams.push(team("team_front", "Front desk", [sam.id]));

  let address: AdminAddress = {
    id: "mbx_front",
    address: `front@${domain}`,
    displayName: "Front desk",
    ownerUserId: null,
    teamId: "team_front",
    delivery: "inbox",
    listPosting: "workspace",
    isPrimary: false,
    aliasOf: null,
    forwardTo: null,
    catchAll: false,
    icon: null,
    color: null,
    domain,
    createdByUserId: sam.id,
    createdAt: "2026-12-10T09:00:00.000Z",
    updatedAt: "2026-12-10T09:00:00.000Z",
    kind: "shared",
  };

  const api = mailApi(sam, new FakeMail().fakes());

  api.answer({
    adminPeople: { state: () => stateOf(directory, sam) },
    adminWorkspace: { updates: () => upToDate },
    adminWebhooks: { list: () => noWebhooks },
    mailAdmin: {
      addresses: () => ({
        ok: true,
        mailboxes: [address],
        domains: [domain],
        unlistedDomains: [],
      }),
      updateAddress: ({ payload }) => {
        address = { ...address, ...payload };

        return { ok: true };
      },
      // An open team inbox shows its signature too.
      teamSignature: () => ({ ok: true, signature: null }),
      // And, once it forwards, where to.
      forwardDestinations: () => ({
        ok: true,
        connected: false,
        destinations: [],
      }),
    },
  });

  const editor = role("dialog", { name: `Edit front@${domain}` });

  return playApp({ url: "/admin/teams/team_front", api }, (play) =>
    Effect.gen(function* () {
      const row = role("button", { name: /^front@/u });

      yield* play.expect(inside(row, text("FD"))).toExist();
      yield* play.click(row);
      yield* play.click(role("button", { name: "Edit address" }));

      // Words aren't an icon.
      yield* play.type(inside(editor, label("Or type an emoji")), "FD");
      yield* play.click(
        inside(editor, role("button", { name: "Save address" }))
      );
      yield* play.expect(inside(editor, text("Use one emoji"))).toExist();

      yield* play.click(inside(editor, role("button", { name: "🛟" })));
      yield* play.click(inside(editor, role("button", { name: "Peach" })));
      yield* play
        .expect(inside(editor, role("button", { name: "Peach" })))
        .toHaveAttribute("aria-pressed", "true");
      yield* play.click(
        inside(editor, role("button", { name: "Save address" }))
      );
      expect(api.bodies("PATCH", "/api/admin/mailboxes/mbx_front")).toEqual([
        { icon: "🛟", color: "peach" },
      ]);
      // The list shows the inbox's face as Mail will.
      yield* play.expect(inside(row, text("🛟"))).toExist();

      // An icon left wrong doesn't stop the inbox becoming a forward,
      // which shows no face: it isn't checked or sent.
      yield* play.click(role("button", { name: "Edit address" }));
      yield* play.type(inside(editor, label("Or type an emoji")), "FD");
      yield* play.click(inside(editor, role("radio", { name: /Forward/u })));
      yield* play.type(
        inside(editor, label("Forward to")),
        "desk@partner.example"
      );
      yield* play.click(
        inside(editor, role("button", { name: "Save address" }))
      );
      yield* play.expect(inside(editor, text("Use one emoji"))).toBeAbsent();
      yield* play.click(
        inside(role("alertdialog"), role("button", { name: "Change delivery" }))
      );
      const sent = api.bodies("PATCH", "/api/admin/mailboxes/mbx_front").at(-1);

      expect(sent).toMatchObject({ delivery: "forward" });
      expect(sent).not.toHaveProperty("icon");
    })
  );
});

test("a new address and its forward destinations are checked in the form", () => {
  const directory = demoDirectory();
  directory.teams.push(team("team_front", "Front desk", [sam.id]));
  const api = mailApi(sam, new FakeMail().fakes());

  api.answer({
    adminPeople: { state: () => stateOf(directory, sam) },
    adminWorkspace: { updates: () => upToDate },
    adminWebhooks: { list: () => noWebhooks },
    mailAdmin: {
      addresses: () => ({
        ok: true,
        mailboxes: [],
        domains: [domain],
        unlistedDomains: [],
      }),
      forwardDestinations: () => ({
        ok: true,
        connected: false,
        destinations: [],
      }),
    },
  });

  const form = role("dialog", { name: "New address" });
  const badName = text("Use letters, numbers", { exact: false });
  const badForward = text("Enter full addresses", { exact: false });

  return playApp(
    { url: "/admin/teams/team_front?dialog=address%3Anew", api },
    (play) =>
      Effect.gen(function* () {
        yield* play.type(inside(form, label("Address")), "bad name!!");
        yield* play.click(inside(form, role("radio", { name: /^Forward/u })));
        yield* play.type(
          inside(form, label("Forward to")),
          "not an address, desk@partner.example"
        );
        yield* play.click(
          inside(form, role("button", { name: "Add address" }))
        );
        yield* play.expect(inside(form, badName)).toExist();
        yield* play.expect(inside(form, badForward)).toExist();

        yield* play.type(inside(form, label("Address")), "front.desk");
        yield* play.type(
          inside(form, label("Forward to")),
          "desk@partner.example"
        );
        yield* play.expect(inside(form, badName)).toBeAbsent();
        yield* play.expect(inside(form, badForward)).toBeAbsent();
      })
  );
});

test("a people manager reads an administrator's addresses without changing them", () => {
  const directory = demoDirectory();
  const manager = { ...kate, permissions: ["manage_people"] };
  const api = mailApi(manager, new FakeMail().fakes());

  api.answer({
    adminPeople: {
      state: () => stateOf(directory, manager),
      ...noSessions,
    },
    adminWorkspace: { updates: () => upToDate },
    mailAdmin: {
      addresses: () => ({
        ok: true,
        mailboxes: [
          personal("mbx_sam", "sam", sam.id),
          personal("mbx_alex", "alex", "usr_demo_invited"),
        ],
        domains: [domain],
        unlistedDomains: [],
      }),
    },
  });

  const panel = role("region", { name: "Mailboxes" });
  const inPanel = (name: string) => inside(panel, role("button", { name }));

  return playApp(
    { url: `/admin/people/${sam.id}?dialog=address%3Ambx_sam`, api },
    (play) =>
      Effect.gen(function* () {
        // A link to the address's dialog opens nothing here.
        yield* play.click(inside(panel, role("button", { name: /^sam@/u })));
        yield* play.expect(inside(panel, text("Display name"))).toExist();
        yield* play.expect(role("dialog")).toBeAbsent();
        yield* play.expect(inPanel("Add")).toBeAbsent();
        yield* play.expect(inPanel("Edit address")).toBeAbsent();
        yield* play.expect(inPanel("Delete")).toBeAbsent();
        yield* play.expect(text("auto-reply", { exact: false })).toBeAbsent();

        // Someone they may manage keeps the actions.
        yield* goto("/admin/people/usr_demo_invited");
        yield* play.click(inside(panel, role("button", { name: /^alex@/u })));
        yield* play.expect(inPanel("Add")).toExist();
        yield* play.expect(inPanel("Edit address")).toExist();
      })
  );
});

test("deleting an address moves focus to the one beside it, then to Add", () => {
  let mailboxes = ["one", "two"].map((handle) =>
    personal(`mbx_${handle}`, handle, kate.id)
  );

  const api = mailApi(sam, new FakeMail().fakes());

  api.answer({
    adminPeople: {
      state: () => stateOf(demoDirectory(), sam),
      ...noSessions,
    },
    adminWorkspace: { updates: () => upToDate },
    adminWebhooks: { list: () => noWebhooks },
    mailAdmin: {
      addresses: () => ({
        ok: true,
        mailboxes,
        domains: [domain],
        unlistedDomains: [],
      }),
      deleteAddress: ({ params }) => {
        mailboxes = mailboxes.filter((mailbox) => mailbox.id !== params.id);

        return { ok: true, mailboxId: params.id };
      },
    },
  });

  const remove = (handle: string) => [
    role("button", { name: new RegExp(`^${handle}@`, "u") }),
    role("button", { name: "Delete" }),
    inside(role("alertdialog"), role("button", { name: "Delete address" })),
  ];

  return playApp({ url: `/admin/people/${kate.id}`, api }, (play) =>
    Effect.gen(function* () {
      for (const step of remove("two")) yield* play.click(step);
      yield* play.expect(role("button", { name: /^one@/u })).toBeFocused();

      for (const step of remove("one")) yield* play.click(step);
      yield* play.expect(role("button", { name: "Add" })).toBeFocused();
    })
  );
});
