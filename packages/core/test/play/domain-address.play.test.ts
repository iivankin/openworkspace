import { expect, test } from "bun:test";

import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import type { Locator } from "effect/ui/testing";
import { Locator as L } from "effect/ui/testing";

import type { AppPlay } from "../../testing/play/app.ts";
import { playApp } from "../../testing/play/app.ts";
import { adminApi } from "./admin.fixture.ts";
import { demoApi, demoWorkspace, sam } from "./demo.fixture.ts";

const { role } = HtmlLocator;

/** First-time setup with these domains. */
function setup(setupDomains: string[]) {
  const workspace = { ...demoWorkspace(), needsBootstrap: true, setupDomains };

  return demoApi(null, {}, workspace);
}

/** An edit the browser makes in one go: a paste. */
const paste = (play: AppPlay, field: Locator.Locator, value: string) =>
  play.fire(field, "input", {
    value,
    inputType: "insertFromPaste",
    composing: false,
    checked: false,
    files: [],
  });

/** Typing, keystroke by keystroke: the field's value as it ends up. */
const typeKeys = (play: AppPlay, field: Locator.Locator, value: string) =>
  play.fire(field, "input", {
    value,
    inputType: "insertText",
    composing: false,
    checked: false,
    files: [],
  });

const email = role("textbox", { name: "Email address" });
const invalid = L.attr("aria-invalid", "true");
const heading = role("heading", { name: "Set up your workspace" });

test("setup with one domain takes the local part beside the fixed domain", () =>
  playApp({ url: "/", api: setup(["acme.co"]) }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(heading).toExist();
      yield* play.expect(email).toHaveAttribute("autocomplete", "off");
      yield* play.expect(L.text("@acme.co")).toExist();
      yield* play.expect(L.text("What you sign in with.")).toExist();
      yield* play.expect(role("combobox", { name: "Domain" })).toBeAbsent();

      // A pasted address on the domain leaves its local part.
      yield* paste(play, email, "ada@acme.co");
      yield* play.expect(email).toHaveValue("ada");
      yield* play.expect(L.and(email, invalid)).toBeAbsent();

      // One on another domain keeps the local part and says which domain to use.
      yield* paste(play, email, "ada@gmail.com");
      yield* play.expect(email).toHaveValue("ada");
      yield* play.expect(email).toHaveAttribute("aria-invalid", "true");
      yield* play
        .expect(role("alert"))
        .toHaveText(
          "gmail.com isn't a workspace domain. Use an address at acme.co."
        );
      yield* play.expect(L.text("What you sign in with.")).toBeAbsent();

      // Typing again clears it; a typed address on another domain settles when the field is left.
      yield* play.focus(email);
      yield* typeKeys(play, email, "ada@acme.com");
      yield* play.expect(email).toHaveValue("ada@acme.com");
      yield* play.expect(role("alert")).toBeAbsent();
      yield* play.focus(HtmlLocator.label("Full name"));
      yield* play.expect(email).toHaveValue("ada");
      yield* play
        .expect(role("alert"))
        .toHaveText(/acme\.com isn't a workspace domain/u);
    })
  ));

test("setup with several domains picks the domain beside the local part", () => {
  const api = setup(["example.com", "example.org", "mail.example.net"]);

  api.answer({
    access: {
      mockBootstrap: () => ({
        ok: false,
        error: { code: "CONFLICT", message: "Account is already set up" },
      }),
    },
  });

  return playApp({ url: "/", api }, (play) =>
    Effect.gen(function* () {
      // The domain is a kit select: its trigger shows the picked one.
      const domain = role("combobox", { name: "Domain" });
      yield* play.expect(domain).toHaveText("@example.com");

      // A typed address on a listed domain moves into the picker.
      yield* play.focus(email);
      yield* typeKeys(play, email, "ada@example.org");
      yield* play.expect(email).toHaveValue("ada@example.org");
      yield* play.blur(email);
      yield* play.expect(email).toHaveValue("ada");
      yield* play.expect(domain).toHaveText("@example.org");

      yield* play.click(domain);
      yield* play.click(role("option", { name: "@mail.example.net" }));
      yield* play.expect(domain).toHaveText("@mail.example.net");

      // The account is created on the address the field shows.
      yield* play.type(HtmlLocator.label("Full name"), "Ada Lovelace");
      yield* play.click(
        role("button", { name: "Create local demo without passkey" })
      );
      yield* play.expect(L.text("Account is already set up")).toExist();
      expect(api.bodies("POST", "/api/auth/mock/bootstrap")).toEqual([
        { name: "Ada Lovelace", email: "ada@mail.example.net" },
      ]);
    })
  );
});

test("inviting a person takes an address on the workspace's domain", () => {
  const { api } = adminApi(sam);

  return playApp({ url: "/admin/people/invite", api }, (play, browser) =>
    Effect.gen(function* () {
      const dialog = role("dialog", { name: "Invite person" });
      const address = L.inside(dialog, role("textbox", { name: "Address" }));
      const invite = L.inside(dialog, role("button", { name: "Invite" }));
      const copy = role("button", { name: "Copy invitation link" });

      yield* play.type(
        L.inside(dialog, HtmlLocator.placeholder("Full name")),
        "Grace Hopper"
      );
      yield* play.expect(L.inside(dialog, L.text("@demo.example"))).toExist();

      yield* paste(play, address, "grace@demo.example");
      yield* play.expect(address).toHaveValue("grace");
      yield* play.expect(L.and(address, invalid)).toBeAbsent();

      yield* paste(play, address, "grace@gmail.com");
      yield* play.expect(address).toHaveValue("grace");
      yield* play
        .expect(L.inside(dialog, role("alert")))
        .toHaveText(
          "gmail.com isn't a workspace domain. Use an address at demo.example."
        );

      // Not sent while the address is on another domain.
      yield* play.click(invite);
      yield* play
        .expect(L.inside(dialog, role("alert")))
        .toHaveText(/gmail\.com isn't a workspace domain/u);
      expect(api.requests("POST", "/api/admin/invitations")).toHaveLength(0);

      yield* paste(play, address, "grace@demo.example");
      yield* play.click(invite);
      expect(api.bodies("POST", "/api/admin/invitations")).toEqual([
        { name: "Grace Hopper", email: "grace@demo.example" },
      ]);
      const done = role("dialog", { name: "Grace Hopper is invited" });
      yield* play.expect(L.inside(done, copy)).toExist();
      yield* play
        .expect(L.inside(done, L.text("Invitation for grace@demo.example")))
        .toExist();
      yield* play.click(L.inside(done, role("button", { name: "Done" })));
      expect(browser.path()).toBe("/admin/people");

      // Sam already belongs to this workspace. His failed invite must not offer Grace's link.
      yield* play.click(role("button", { name: "Invite person" }));
      yield* play.type(
        L.inside(dialog, HtmlLocator.placeholder("Full name")),
        "Sam again"
      );
      yield* play.type(address, "sam");
      yield* play.expect(copy).toBeAbsent();
      yield* play.click(invite);
      expect(api.requests("POST", "/api/admin/invitations")).toHaveLength(2);
      yield* play.expect(invite).toBeDisabled(false);
      yield* play.expect(copy).toBeAbsent();
    })
  );
});
