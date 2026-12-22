/** Mail's address editors, in a team's page under Administration → Teams. */
import { expect, test } from "bun:test";

import {
  demoDirectory,
  noWebhooks,
  stateOf,
  team,
  upToDate,
} from "@open-workspace/core/testing/play/admin";
import { back, playApp } from "@open-workspace/core/testing/play/app";
import { domain, sam } from "@open-workspace/core/testing/play/demo";
import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import type { AdminAddress } from "../../shared/api/groups/mail-admin.ts";
import { FakeMail, mailApi } from "./mail.fixture.ts";

const { role, label } = HtmlLocator;
const { inside, text } = Locator;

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
