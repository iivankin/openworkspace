/**
 * Webhooks about mail: the editor offers mail's events and mailboxes, and
 * says when an endpoint's mailboxes stop getting events. The Worker decides
 * what is available (stack tests); these fake its answers.
 */
import { expect, test } from "bun:test";

import { follow, goto, playApp } from "@open-workspace/core/testing/play/app";
import { kate, sam } from "@open-workspace/core/testing/play/demo";
import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import type {
  Webhook,
  WebhookListing,
} from "../../../core/shared/api/groups/admin-webhooks.ts";
import { FakeMail, mailApi, nth } from "./mail.fixture.ts";
import type { MailApiFake } from "./mail.fixture.ts";

const { role, label } = HtmlLocator;
const { inside, text } = Locator;

const hooksMailbox = { id: "mbx_hooks", label: "hooks@demo.example" };

/**
 * The workspace's webhooks, in memory: what was saved, by whom, and which
 * of its mailboxes still get events (`lost` and `gone` say which don't).
 */
class FakeWebhooks {
  readonly webhooks: (Webhook & { savedBy: string | null })[] = [];
  readonly lost = new Set<string>();
  readonly gone = new Set<string>();
  private count = 0;

  constructor(private readonly api: MailApiFake) {}

  listing(webhook: Webhook & { savedBy: string | null }) {
    const listing: WebhookListing = {
      ...webhook,
      resources: webhook.resourceIds.map((id) => ({
        id,
        label: this.gone.has(id) ? null : hooksMailbox.label,
        kind: this.gone.has(id) ? null : "mailbox",
        available: !this.gone.has(id) && !this.lost.has(id),
      })),
    };

    return listing;
  }

  fakes() {
    this.api.answer({
      adminWebhooks: {
        list: () => ({
          ok: true,
          webhooks: this.webhooks.map((webhook) => this.listing(webhook)),
          deliveries: [],
          resources: [
            {
              kind: "mailbox",
              label: "Mailboxes",
              items: this.gone.has(hooksMailbox.id) ? [] : [hooksMailbox],
            },
          ],
        }),
        create: ({ payload }) => {
          this.count += 1;

          const webhook = {
            ...payload,
            id: `whk_${this.count}`,
            managedBy: null,
            createdByUserId: this.api.user?.id ?? "",
            createdAt: "2026-12-10T09:00:00.000Z",
            updatedAt: "2026-12-10T09:00:00.000Z",
          };

          this.webhooks.push({
            ...webhook,
            savedBy: this.api.user?.name ?? null,
          });

          return { ok: true, webhook, signingSecret: "whsec_play" };
        },
        update: ({ params, payload }) => this.save(params.id, payload),
        replace: ({ params, payload }) => this.save(params.id, payload),
        test: () => ({ ok: true }),
      },
    });
  }

  /** Saves changes as the signed-in administrator: their access now counts. */
  private save(id: string, change: Partial<Webhook>) {
    const index = this.webhooks.findIndex((webhook) => webhook.id === id);
    const before = this.webhooks[index];

    if (!before) {
      return {
        ok: false,
        error: { code: "NOT_FOUND", message: "Webhook not found" },
      } as const;
    }

    const saved = {
      ...before,
      ...change,
      savedBy: this.api.user?.name ?? null,
      updatedAt: "2026-12-10T10:00:00.000Z",
    };

    this.webhooks[index] = saved;
    this.lost.clear();
    const { savedBy: _, ...webhook } = saved;

    return { ok: true as const, webhook };
  }
}

/** Administration checks for a newer release: this is the latest. */
const latest = {
  ok: true,
  checkFailed: false,
  current: "0.8.0",
  latest: "0.8.0",
  releases: [],
} as const;

function setup(user = sam) {
  const api = mailApi(user, new FakeMail().fakes());
  const hooks = new FakeWebhooks(api);
  hooks.fakes();
  api.answer({ adminWorkspace: { updates: () => latest } });

  return { api, hooks };
}

test("a mail webhook names its mailboxes and says when one stops", () => {
  // Kate manages webhooks and can open the hooks mailbox.
  const { api, hooks } = setup({ ...kate, permissions: ["manage_webhooks"] });

  const resume = role("button", { name: "Resume delivery with my access" });

  return playApp({ url: "/admin/webhooks", api }, (play, browser) =>
    Effect.gen(function* () {
      yield* follow(play, nth(role("link", { name: "Add a webhook" }), 0));
      yield* play.type(label("Name"), "Help desk");
      const url = label("Endpoint URL");
      yield* play.focus(url);
      yield* play.type(url, "http://desk.example.com/hooks");
      // Checked once the field is left.
      yield* play.blur(url);
      yield* play.expect(text("Webhook URL must use HTTPS")).toExist();
      yield* play.focus(url);
      yield* play.type(url, "https://desk.example.com/hooks");
      yield* play.expect(text("Webhook URL must use HTTPS")).toBeAbsent();

      const events = role("group", { name: "Events" });
      yield* play.click(nth(inside(events, role("checkbox")), 0));
      yield* play.click(
        inside(events, role("checkbox", { name: /Email received/u }))
      );
      const mailboxes = role("group", { name: "Mailboxes" });
      yield* play.expect(mailboxes).toHaveText(/only while you can open them/u);
      const create = role("button", { name: "Create webhook" });

      // Forms say what's missing on save: without a mailbox, nothing is created.
      const noMailbox = text("Choose what its events are about.");
      yield* play.click(create);
      yield* play.expect(noMailbox).toExist();
      yield* play
        .expect(role("heading", { name: "Copy the signing secret" }))
        .toBeAbsent();
      yield* play.click(
        inside(mailboxes, role("checkbox", { name: /hooks@demo\.example/u }))
      );
      yield* play.expect(noMailbox).toBeAbsent();
      yield* play.click(create);
      yield* play
        .expect(role("heading", { name: "Copy the signing secret" }))
        .toExist();
      expect(api.bodies("POST", "/api/admin/webhooks")).toMatchObject([
        {
          name: "Help desk",
          url: "https://desk.example.com/hooks",
          events: ["email.received"],
          resourceIds: [hooksMailbox.id],
        },
      ]);
      yield* play.click(role("button", { name: "Done" }));

      // Created, the editor closes on the list; the endpoint opens from its row.
      yield* follow(play, role("link", { name: /Help desk/u }));
      expect(browser.path()).toBe("/admin/webhooks/whk_1");

      // Kate saved it, then left the team: the administrator resumes it.
      api.user = sam;
      hooks.lost.add(hooksMailbox.id);
      const page = yield* browser.reload();
      yield* page.click(resume);
      expect(api.bodies("PATCH", "/api/admin/webhooks/whk_1")).toEqual([
        { resourceIds: [hooksMailbox.id] },
      ]);
      yield* page.expect(resume).toBeAbsent();
      // Saved, the editor closes: nothing is left to save.
      yield* page.expect(role("button", { name: "Save changes" })).toBeAbsent();

      // The mailbox goes away: its mail can no longer be delivered, and both views say so.
      hooks.gone.add(hooksMailbox.id);
      yield* goto("/admin/webhooks");
      const again = yield* browser.reload();
      const row = role("link", { name: /Help desk/u });
      yield* again.expect(inside(row, text("Partly unavailable"))).toExist();
      yield* again
        .expect(row)
        .toHaveText(/Events about 1 of 1 are not delivered/u);
      yield* follow(again, row);
      yield* again.expect(resume).toBeAbsent();
      yield* again
        .expect(
          text(
            "Something it covered is gone or no longer gets events; remove it here."
          )
        )
        .toExist();
    })
  );
});

test("renaming a webhook preserves a pause made by another administrator", () => {
  const { api, hooks } = setup();

  const data = {
    name: "Rename this endpoint",
    url: "https://hooks.example.org/notify",
    events: ["email.received"],
    resourceIds: ["mbx_demo_personal"],
    enabled: true,
  };

  hooks.webhooks.push({
    ...data,
    id: "whk_rename",
    managedBy: null,
    createdByUserId: sam.id,
    createdAt: "2026-12-10T09:00:00.000Z",
    updatedAt: "2026-12-10T09:00:00.000Z",
    savedBy: sam.name,
  });

  const path = "/api/admin/webhooks/whk_rename";
  const name = label("Name");

  return playApp({ url: "/admin/webhooks/whk_rename", api }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(name).toHaveValue(data.name);

      // Another administrator pauses it meanwhile.
      const [hook] = hooks.webhooks;

      if (hook) hooks.webhooks[0] = { ...hook, enabled: false };
      yield* play.type(name, "Renamed endpoint");
      yield* play.click(role("button", { name: "Save changes" }));
      expect(api.bodies("PATCH", path)).toEqual([{ name: "Renamed endpoint" }]);
      expect(hooks.webhooks[0]).toMatchObject({
        name: "Renamed endpoint",
        enabled: false,
      });

      // Saved, the editor closes; opened again, it shows the pause it kept.
      const row = role("link", { name: /Renamed endpoint/u });
      yield* follow(play, row);
      yield* play
        .expect(role("switch", { name: /Endpoint enabled/u }))
        .toBeChecked(false);

      const url = label("Endpoint URL");
      const sendTest = role("button", { name: "Send test" });
      yield* play.type(url, "https://new.example.org/hook");
      yield* play.expect(sendTest).toBeDisabled();
      yield* play.type(url, data.url);
      yield* play.expect(sendTest).toBeDisabled(false);
      yield* play.type(url, "https://new.example.org/hook");
      yield* play.click(role("button", { name: "Save changes" }));
      yield* follow(play, row);
      yield* play.expect(url).toHaveValue("https://new.example.org/hook");
      yield* play.expect(sendTest).toBeDisabled(false);
    })
  );
});
