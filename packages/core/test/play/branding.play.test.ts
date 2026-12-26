import { expect, test } from "bun:test";

import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { goto, playApp } from "../../testing/play/app.ts";
import { demoApi, demoWorkspace, sam, upToDate } from "./demo.fixture.ts";

const { role } = HtmlLocator;
const { inside, text } = Locator;

test("the workspace name replaces the product's in the tab", () => {
  const workspace = demoWorkspace();

  const api = demoApi(
    sam,
    {
      account: { apps: () => ({ ok: true, apps: [] }) },
      adminWorkspace: {
        updates: () => upToDate,
        renameWorkspace: ({ payload }) => {
          workspace.name = payload.name === "" ? null : payload.name;

          return { ok: true, name: workspace.name };
        },
      },
    },
    workspace
  );

  return playApp({ url: "/admin/branding", api }, (play) =>
    Effect.gen(function* () {
      const title = () => play.root.head().title;
      const shown = role("region", { name: "Workspace name" });
      yield* play.expect(shown).toHaveText(/Not set: OpenWorkspace is shown/u);
      expect(title()).toBe("Branding · OpenWorkspace");

      const dialog = role("dialog", { name: "Workspace name" });
      const name = inside(dialog, role("textbox", { name: "Workspace name" }));

      const rename = (value: string) =>
        Effect.gen(function* () {
          yield* play.click(role("button", { name: "Edit workspace name" }));
          yield* play.type(name, value);
          yield* play.click(
            inside(dialog, role("button", { name: "Save name" }))
          );
          yield* play.expect(dialog).toBeAbsent();
        });

      yield* play.click(role("button", { name: "Edit workspace name" }));
      yield* play.expect(name).toHaveValue("");
      yield* play.click(inside(dialog, role("button", { name: "Cancel" })));

      yield* rename("Northwind Studio");
      yield* play.expect(text("Name saved")).toExist();
      yield* play.expect(shown).toHaveText(/Northwind Studio/u);
      expect(title()).toBe("Branding · Northwind Studio");
      // Branding has its own data: the directory isn't read.
      expect(api.requests("GET", "/api/admin/state")).toHaveLength(0);

      // The tab carries it on other screens too.
      yield* goto("/");
      expect(title()).toBe("Home · Northwind Studio");
      yield* goto("/admin/branding");

      yield* rename("Northwind Research");
      yield* play.expect(shown).toHaveText(/Northwind Research/u);
      expect(title()).toBe("Branding · Northwind Research");

      yield* rename("");
      yield* play.expect(text("Name removed")).toExist();
      expect(title()).toBe("Branding · OpenWorkspace");
    })
  );
});

test("the branding section opens on phones", () =>
  playApp(
    {
      url: "/admin/branding",
      api: demoApi(sam, { adminWorkspace: { updates: () => upToDate } }),
      phone: true,
    },
    (play) =>
      Effect.gen(function* () {
        yield* play
          .expect(role("heading", { name: "Branding", level: 1 }))
          .toExist();
        yield* play
          .expect(role("region", { name: "Workspace name" }))
          .toExist();
        yield* play.expect(text("Upload logo")).toExist();
      })
  ));
