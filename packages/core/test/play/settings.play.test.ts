import { expect, test } from "bun:test";

import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import type { ConnectedApp } from "../../shared/api/groups/account.ts";
import { follow, playApp } from "../../testing/play/app.ts";
import { origin } from "../../testing/play/environment.ts";
import { demoApi, sam, scopes } from "./demo.fixture.ts";

const { role } = HtmlLocator;
const { inside, text } = Locator;

test("Settings → MCP shows how to connect a client, and points to Connected apps", () =>
  playApp(
    {
      url: "/settings/mcp",
      api: demoApi(sam, {
        account: { connectedApps: () => ({ ok: true, apps: [] }) },
      }),
    },
    (play, browser) =>
      Effect.gen(function* () {
        const endpoint = `${origin}/mcp`;
        yield* play.expect(text(endpoint)).toExist();
        yield* play
          .expect(role("button", { name: "Copy server URL" }))
          .toExist();

        // Each client gets its own snippet and, where it needs one, a sign-in step.
        const clients = role("tablist", { name: "MCP clients" });
        yield* play
          .expect(inside(clients, role("tab", { name: "Claude Code" })))
          .toHaveAttribute("aria-selected", "true");
        yield* play
          .expect(
            text(`claude mcp add --transport http openworkspace ${endpoint}`)
          )
          .toExist();
        yield* play
          .expect(text("Then run /mcp in Claude Code and choose Authenticate."))
          .toExist();
        yield* play.click(inside(clients, role("tab", { name: "Codex" })));
        yield* play
          .expect(text("[mcp_servers.openworkspace]", { exact: false }))
          .toExist();
        yield* play
          .expect(text("Then run codex mcp login openworkspace."))
          .toExist();

        // Approved apps are no longer listed here.
        yield* play
          .expect(role("button", { name: /Disconnect/u }))
          .toHaveCount(0);
        yield* follow(
          play,
          inside(
            text("Clients you approve are listed under", { exact: false }),
            role("link", { name: "Connected apps" })
          )
        );
        expect(browser.path()).toBe("/settings/connected-apps");
        expect(play.root.head().title).toBe("Connected apps · OpenWorkspace");
      })
  ));

test("Settings → Connected apps lists the apps you approved and disconnects them", () => {
  const name = "Test editor";

  // Approved with people.read and offline_access; administration was left unchecked.
  let apps: ConnectedApp[] = [
    {
      clientId: "cli_editor",
      name,
      registration: "dynamic",
      grantedAt: "2026-12-01T10:00:00.000Z",
      scopes: [scopes["people.read"], scopes.offline_access],
      host: "127.0.0.1:33418",
      lastUsedAt: null,
    },
  ];

  const api = demoApi(sam, {
    account: {
      connectedApps: () => ({ ok: true, apps }),
      disconnectApp: ({ params }) => {
        apps = apps.filter((app) => app.clientId !== params.clientId);

        return { ok: true };
      },
    },
  });

  return playApp({ url: "/settings/connected-apps", api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.expect(role("heading", { name: "Connected apps" })).toExist();

      const app = inside(
        role("list", { name: "Connected apps" }),
        role("listitem", { name })
      );

      yield* play.expect(app).toHaveText(/127\.0\.0\.1:33418/u);
      yield* play.expect(app).toHaveText(/Connected/u);
      yield* play.expect(app).toHaveText(/not used yet/iu);

      // What it may do, in plain words and by area.
      const granted = inside(app, HtmlLocator.label(`What ${name} may do`));
      yield* play.expect(inside(granted, role("term"))).toHaveCount(2);
      yield* play
        .expect(inside(granted, Locator.and(role("term"), text("People"))))
        .toExist();
      yield* play
        .expect(
          inside(granted, Locator.and(role("term"), text("Your profile")))
        )
        .toExist();
      yield* play
        .expect(granted)
        .toHaveText(/See the people and teams in the workspace/u);
      yield* play
        .expect(granted)
        .toHaveText(/Stay connected while you are away/u);

      // Administrators are pointed to the workspace-wide list.
      yield* play
        .expect(role("link", { name: "Administration, Connected apps" }))
        .toExist();

      yield* play.click(
        inside(app, role("button", { name: `Disconnect ${name}` }))
      );
      const dialog = role("alertdialog");
      yield* play
        .expect(dialog)
        .toHaveText(
          new RegExp(`${name} loses access to your account at once\\.`, "u")
        );
      yield* play.click(inside(dialog, role("button", { name: "Disconnect" })));
      expect(
        api.requests("DELETE", "/api/auth/connected-apps/cli_editor")
      ).toHaveLength(1);
      yield* play.expect(text(`${name} disconnected`)).toExist();
      yield* play.expect(role("listitem", { name })).toBeAbsent();

      // With every app disconnected, the page says how one gets here.
      yield* play.expect(text("No apps connected")).toExist();
      yield* follow(play, role("link", { name: "Connect an AI agent" }));
      expect(browser.path()).toBe("/settings/mcp");
    })
  );
});
