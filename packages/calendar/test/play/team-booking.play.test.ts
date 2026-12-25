/**
 * A team's booking pages on its page in Administration: who hosts, what the
 * form refuses, and changing a page. The Worker shares out the meetings; the
 * stack tests cover that.
 */
import { expect, test } from "bun:test";

import {
  demoDirectory,
  stateOf,
  team,
  upToDate,
} from "@open-workspace/core/testing/play/admin";
import { playApp } from "@open-workspace/core/testing/play/app";
import { kate, sam } from "@open-workspace/core/testing/play/demo";
import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import type { TeamBookingType } from "../../shared/api.ts";
import { calendarApi, FakeCalendar } from "./calendar.fixture.ts";

const { role, label } = HtmlLocator;
const { inside, text } = Locator;

const TYPES = "/api/admin/calendars/teams/team_care/booking-types";

const demo: TeamBookingType = {
  id: "bt_demo",
  url: "https://example.com/book/customer-care/demo",
  slug: "demo",
  title: "Product demo",
  description: "",
  location: "",
  duration: 30,
  interval: 30,
  bufferBefore: 0,
  bufferAfter: 0,
  notice: 0,
  horizon: 30,
  dailyCap: null,
  weekly: Array.from({ length: 7 }, () => [{ start: "09:00", end: "17:00" }]),
  overrides: {},
  timeZone: "UTC",
  mailboxId: null,
  hosting: "any",
  hostIds: null,
  enabled: true,
};

/** A team of Kate and Sam whose booking pages follow what the panel saves. */
function teamApi(
  types: TeamBookingType[] = [],
  people = [kate, sam].map(({ id, name }) => ({ id, name }))
) {
  const directory = demoDirectory();
  directory.teams.push(team("team_care", "Customer care", [sam.id, kate.id]));
  const api = calendarApi(sam, new FakeCalendar().fakes());
  let stored = types;

  api.answer({
    adminPeople: { state: () => stateOf(directory, sam) },
    adminWorkspace: { updates: () => upToDate },
    calendarAdmin: {
      team: () => ({ ok: true, calendar: null }),
      teamBooking: () => ({
        ok: true,
        types: stored,
        base: "https://example.com/book",
        handle: "customer-care",
        people,
        senders: null,
      }),
      createTeamType: ({ payload }) => {
        const type = { ...demo, ...payload, id: "bt_new" };
        stored = [...stored, type];

        return { ok: true, type };
      },
      updateTeamType: ({ params, payload }) => {
        const type = { ...demo, ...payload, id: params.id };
        stored = stored.map((item) => (item.id === params.id ? type : item));

        return { ok: true, type };
      },
      deleteTeamType: ({ params }) => {
        stored = stored.filter((item) => item.id !== params.id);

        return { ok: true };
      },
    },
  });

  return api;
}

test("a team's page is added with who hosts it, and needs someone to", () => {
  const api = teamApi();

  return playApp({ url: "/admin/teams/team_care", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("button", { name: "Add a booking page" }));
      const dialog = role("dialog", { name: "New booking page" });
      const host = (name: string) => inside(dialog, role("checkbox", { name }));
      yield* play.type(inside(dialog, label("Title")), "Onboarding");
      yield* play.click(
        inside(dialog, role("radio", { name: /Everyone together/u }))
      );
      yield* play.expect(host(kate.name)).toBeChecked();
      yield* play.click(host(kate.name));
      yield* play.click(host(sam.name));
      const save = inside(dialog, role("button", { name: "Add" }));
      yield* play.click(save);
      yield* play
        .expect(inside(dialog, role("alert")))
        .toHaveText("Pick at least one person");
      expect(api.bodies("POST", TYPES)).toEqual([]);

      yield* play.click(host(sam.name));
      yield* play.click(save);
      yield* play.expect(dialog).toBeAbsent();
      expect(api.bodies("POST", TYPES)).toMatchObject([
        {
          title: "Onboarding",
          slug: "onboarding",
          hosting: "all",
          hostIds: [sam.id],
        },
      ]);
      const list = role("list", { name: "The team's booking pages" });
      yield* play.expect(inside(list, text("Onboarding"))).toExist();
      yield* play.expect(inside(list, text("Everyone together"))).toExist();
    })
  );
});

test("a team's page is turned off, given back to everyone, and deleted", () => {
  const api = teamApi([{ ...demo, hostIds: [sam.id] }]);

  return playApp({ url: "/admin/teams/team_care", api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("switch", { name: "Bookable: Product demo" }));
      yield* play.expect(text("· Off")).toExist();
      expect(api.bodies("PUT", `${TYPES}/bt_demo`)).toMatchObject([
        { enabled: false, hosting: "any", hostIds: [sam.id] },
      ]);

      yield* play.click(role("button", { name: "Edit Product demo" }));
      const dialog = role("dialog", { name: "Edit booking page" });
      yield* play.click(inside(dialog, role("checkbox", { name: kate.name })));
      yield* play
        .expect(
          inside(dialog, text("Everyone on the team, and whoever joins it."))
        )
        .toExist();
      yield* play.click(inside(dialog, role("button", { name: "Save" })));
      yield* play.expect(dialog).toBeAbsent();
      expect(api.bodies("PUT", `${TYPES}/bt_demo`).at(-1)).toMatchObject({
        enabled: false,
        hostIds: null,
      });

      yield* play.click(role("button", { name: "Delete Product demo" }));
      yield* play.click(role("button", { name: "Delete page" }));
      yield* play
        .expect(role("list", { name: "The team's booking pages" }))
        .toBeAbsent();
    })
  );
});

test("a team with no one to host yet says so, and its page can be added", () => {
  const api = teamApi([], []);

  return playApp(
    { url: "/admin/teams/team_care?dialog=new-type", api },
    (play) =>
      Effect.gen(function* () {
        const dialog = role("dialog", { name: "New booking page" });
        yield* play
          .expect(
            inside(dialog, text("No one on the team has an active account yet"))
          )
          .toExist();
        yield* play
          .expect(inside(dialog, role("group", { name: "Hosts" })))
          .toBeAbsent();
        yield* play.type(inside(dialog, label("Title")), "Onboarding");
        yield* play
          .expect(inside(dialog, label("Page link")))
          .toHaveValue("onboarding");
        yield* play
          .expect(inside(dialog, text("example.com/book/customer-care/")))
          .toExist();
        yield* play.click(inside(dialog, role("button", { name: "Add" })));
        yield* play.expect(dialog).toBeAbsent();
        expect(api.bodies("POST", TYPES)).toMatchObject([
          { slug: "onboarding", hostIds: null },
        ]);
      })
  );
});
