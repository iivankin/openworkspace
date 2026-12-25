import { expect, test } from "bun:test";

import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import type { McpClient } from "../../shared/api/groups/admin-workspace.ts";
import { playApp } from "../../testing/play/app.ts";
import { sam, scopes } from "./demo.fixture.ts";
import { ssoApi } from "./sso.fixture.ts";

const { role } = HtmlLocator;
const { inside, text } = Locator;

test("administrators see connected apps and can cut them off", () => {
  let allowSelfRegistration = true;

  // Claude registered itself, and Sam allowed it people.read and offline_access.
  let claude: McpClient = {
    id: "cli_claude",
    name: "Claude",
    registration: "dynamic",
    enabled: true,
    lastUsedAt: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    host: "127.0.0.1:33418",
    connections: [
      {
        userId: sam.id,
        name: sam.name,
        grantedAt: "2026-12-01T10:00:00.000Z",
        lastUsedAt: null,
        scopes: [scopes["people.read"], scopes.offline_access],
      },
    ],
  };

  const { api } = ssoApi({
    fakes: {
      adminWorkspace: {
        mcpClients: () => ({
          ok: true,
          allowSelfRegistration,
          clients: [claude],
        }),
        disconnectMcpClient: ({ params }) => {
          claude = {
            ...claude,
            connections: claude.connections.filter(
              (connection) => connection.userId !== params.userId
            ),
          };

          return { ok: true };
        },
        setMcpClientEnabled: ({ payload }) => {
          claude = { ...claude, enabled: payload.enabled };

          return { ok: true };
        },
        setMcpRegistration: ({ payload }) => {
          allowSelfRegistration = payload.allowed;

          return { ok: true };
        },
      },
    },
  });

  return playApp({ url: "/admin/connected-apps", api }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(role("heading", { name: "Connected apps" })).toExist();

      const app = role("region", { name: "Claude" });
      yield* play.expect(app).toHaveText(/127\.0\.0\.1:33418/u);

      const people = inside(
        app,
        role("list", { name: "People who connected Claude" })
      );

      yield* play.expect(people).toHaveText(/Sam Brooks/u);
      yield* play
        .expect(inside(people, text(scopes["people.read"].label)))
        .toExist();

      const confirm = (name: string) =>
        play.click(inside(role("alertdialog"), role("button", { name })));

      yield* play.click(
        inside(
          app,
          role("button", { name: "Disconnect Sam Brooks from Claude" })
        )
      );
      yield* confirm("Disconnect");
      expect(
        api.requests(
          "DELETE",
          `/api/admin/mcp-clients/cli_claude/connections/${sam.id}`
        )
      ).toHaveLength(1);
      yield* play
        .expect(inside(app, text("Nobody is connected right now.")))
        .toExist();

      yield* play.click(
        inside(app, role("button", { name: "Turn off for everyone" }))
      );
      yield* confirm("Turn off");
      yield* play.expect(inside(app, text("Off"))).toExist();
      yield* play.click(inside(app, role("button", { name: "Turn on" })));
      yield* play.expect(inside(app, text("Off"))).toBeAbsent();
      expect(api.bodies("PATCH", "/api/admin/mcp-clients/cli_claude")).toEqual([
        { enabled: false },
        { enabled: true },
      ]);

      // Whether apps may register at all: the server refuses them (stack tests).
      const registration = role("switch", {
        name: /Apps may register themselves/u,
      });

      yield* play.expect(registration).toBeChecked();
      yield* play.click(registration);
      yield* play.expect(registration).toBeChecked(false);
      yield* play.click(registration);
      yield* play.expect(registration).toBeChecked();
      expect(api.bodies("PUT", "/api/admin/mcp-clients/registration")).toEqual([
        { allowed: false },
        { allowed: true },
      ]);
    })
  );
});
