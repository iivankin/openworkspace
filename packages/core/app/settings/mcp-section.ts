import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Tabs } from "effect/ui/kit";
import { Plug } from "lucide";

import { Icon } from "../components/icon.ts";
import { AppRoute } from "../routes.ts";
import { Facts, PageHeader } from "../ui/blocks.ts";
import { CopyButton } from "../ui/copy-button.ts";

type McpClient = {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly snippet: (url: string) => string;
  /** What to do after adding the server, when the client doesn't sign in on its own. */
  readonly signIn?: string;
};

/** The JSON a client's config file holds. */
type JsonConfig = string | { readonly [key: string]: JsonConfig };

const json = (value: JsonConfig) => JSON.stringify(value, null, 2);

const clients: readonly [McpClient, ...McpClient[]] = [
  {
    id: "claude-code",
    label: "Claude Code",
    hint: "Run in your terminal:",
    snippet: (url) => `claude mcp add --transport http openworkspace ${url}`,
    signIn: "Then run /mcp in Claude Code and choose Authenticate.",
  },
  {
    id: "claude",
    label: "Claude",
    hint: "In Claude, open Settings → Connectors → Add custom connector and paste:",
    snippet: (url) => url,
  },
  {
    id: "codex",
    label: "Codex",
    hint: "Add to ~/.codex/config.toml:",
    snippet: (url) =>
      ["[mcp_servers.openworkspace]", `url = "${url}"`].join("\n"),
    signIn: "Then run codex mcp login openworkspace.",
  },
  {
    id: "opencode",
    label: "OpenCode",
    hint: "Add to opencode.jsonc:",
    snippet: (url) =>
      json({
        $schema: "https://opencode.ai/config.json",
        mcp: { openworkspace: { type: "remote", url } },
      }),
    signIn: "Then run opencode mcp auth openworkspace.",
  },
  {
    id: "cursor",
    label: "Cursor",
    hint: "Add to .cursor/mcp.json in your project:",
    snippet: (url) => json({ mcpServers: { openworkspace: { url } } }),
  },
  {
    id: "vscode",
    label: "VS Code",
    hint: "Add to .vscode/mcp.json in your project:",
    snippet: (url) =>
      json({ servers: { openworkspace: { type: "http", url } } }),
  },
  {
    id: "windsurf",
    label: "Windsurf",
    hint: "Add to ~/.codeium/windsurf/mcp_config.json:",
    snippet: (url) =>
      json({ mcpServers: { openworkspace: { serverUrl: url } } }),
  },
  {
    id: "zed",
    label: "Zed",
    hint: "Add to your Zed settings.json:",
    snippet: (url) => json({ context_servers: { openworkspace: { url } } }),
  },
];

const tabs = clients.map((client) => ({ value: client.id }));

export const McpMessage = UiSchema.TaggedEnum({
  SelectedClientTab: { value: Schema.String },
});

/** Settings → MCP: the server URL and how each MCP client adds it. */
export const McpSection = Html.component({
  name: "McpSection",
  /** The page's origin: the MCP server is at its /mcp. */
  props: Schema.Struct({ origin: Schema.String }),
  model: Schema.Struct({ client: Schema.String }),
  message: McpMessage,
}).make({
  init: () => ({ client: clients[0].id }),
  update: {
    SelectedClientTab: ($, { value }) => $.evolve({ client: value }),
  },
  view: (h, model) => {
    const client =
      clients.find((item) => item.id === model.client) ?? clients[0];

    const endpoint = new URL("/mcp", h.props.origin).toString();
    const snippet = client.snippet(endpoint);

    return h.div.class("settings-section").children(
      PageHeader(h, "MCP", "Agents sign in with your account. No tokens."),
      h.section.class("card3").children(
        Facts(h, [
          {
            label: "Server URL",
            value: endpoint,
            mono: true,
            trail: CopyButton(h, {
              key: "server-url",
              props: { text: endpoint, label: "Copy server URL" },
            }),
          },
        ]),
        h.p
          .class("card-note")
          .children(
            "When an app connects you choose what it gets: what it may read or change for you, and administration you manage. It never goes beyond what you can do yourself today."
          )
      ),
      h.h2.class("subhead").children("Connect a client"),
      h.p
        .class("sub-lede")
        .children(
          "Add the server to your MCP client. It opens this site in a browser so you can sign in and approve access; no token to copy."
        ),
      Tabs(h, {
        props: { value: client.id, tabs },
        onEmit: {
          Selected: ({ value }) => McpMessage.SelectedClientTab({ value }),
        },
        view: (parts) =>
          parts.root(h.div.class("client-tabs")).children(
            parts
              .list(h.div.class("tab-strip").attr("aria-label", "MCP clients"))
              .children(
                clients.map((item) =>
                  parts
                    .tab({
                      element: h.button.key(item.id).class("tab-pill"),
                      value: item.id,
                    })
                    .children(item.label)
                )
              ),
            parts
              .panel({
                element: h.div.class("client-panel"),
                value: client.id,
              })
              ?.children(
                h.p.class("hint").children(client.hint),
                h.div.class("snippet").children(
                  h.pre.children(h.code(snippet)),
                  CopyButton(h, {
                    key: `snippet-${client.id}`,
                    props: {
                      text: snippet,
                      label: `Copy ${client.label} config`,
                    },
                  })
                ),
                client.signIn !== undefined &&
                  h.p.class("hint").children(client.signIn)
              )
          ),
      }),
      h.p.class("note").children(
        Icon(h, Plug),
        h.span(
          "Clients you approve are listed under ",
          h.a
            .class("inline-link")
            .attr(
              "href",
              AppRoute.Settings.href({ params: { section: "connected-apps" } })
            )
            .children("Connected apps"),
          ", where you can see what each may do and disconnect it."
        )
      )
    );
  },
});
