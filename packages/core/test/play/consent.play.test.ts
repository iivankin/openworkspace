import { afterEach, expect, test } from "bun:test";

import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { playApp } from "../../testing/play/app.ts";
import { origin } from "../../testing/play/environment.ts";
import { callback, consentApi, requestId } from "./consent.fixture.ts";

const { role } = HtmlLocator;
const { attr, inside, text } = Locator;

const url = `/oidc/consent/${requestId}`;
const permissions = attr("aria-label", "Requested permissions");
const region = (name: string) => inside(permissions, role("region", { name }));

/** The checkbox of the scope whose name is `id` (its tooltip). */
const scopeCheckbox = (id: string) =>
  inside(attr("title", id), role("checkbox"));

// Allow and Deny leave for the app's callback, a page load happy-dom records
// in its location: back to the workspace for the next test.
afterEach(() => {
  location.assign(`${origin}/`);
});

test("the consent screen lists each scope by area, folded, administration off", () => {
  const api = consentApi(["offline_access", "people.read", "admin.teams"]);

  return playApp({ url, api }, (play) =>
    Effect.gen(function* () {
      yield* play
        .expect(role("heading", { name: "Allow Claude to use your account?" }))
        .toExist();
      yield* play.expect(text("Returns you to")).toExist();
      yield* play.expect(text("127.0.0.1:33418")).toExist();

      // Each area starts folded, saying how much of it is allowed.
      const people = region("People");
      const peopleFold = inside(people, role("button", { name: /People/u }));
      yield* play.expect(peopleFold).toHaveText(/1 of 1/u);
      yield* play.expect(peopleFold).toHaveAttribute("aria-expanded", "false");

      // Unfolded, each scope reads as what it does; its name is only a tooltip.
      yield* play.click(peopleFold);
      yield* play.click(
        inside(
          region("Your profile"),
          role("button", { name: /Your profile/u })
        )
      );
      yield* play.expect(scopeCheckbox("people.read")).toBeChecked();
      yield* play
        .expect(inside(people, text("people.read", { exact: false })))
        .toBeAbsent();
      yield* play.expect(scopeCheckbox("offline_access")).toBeChecked();

      // Administration starts off.
      const administration = region("Administration");

      const fold = inside(
        administration,
        role("button", { name: /Administration/u })
      );

      yield* play.expect(fold).toHaveText(/0 of 1/u);
      yield* play.expect(fold).toHaveAttribute("aria-expanded", "false");
      yield* play.click(fold);
      yield* play.expect(scopeCheckbox("admin.teams")).toBeChecked(false);
      yield* play
        .expect(role("note", { name: "Account takeover risk" }))
        .toBeAbsent();

      // Approving sends what was allowed, and the person back to the app with a code.
      yield* play.click(role("button", { name: "Allow" }));
      expect(api.bodies("POST", `/api/oidc/consent/${requestId}`)).toEqual([
        { approved: true, scopes: ["offline_access", "people.read"] },
      ]);
      expect(location.href).toBe(`${callback}?code=fixture-code`);
    })
  );
});

test("a section's checkbox allows or clears all of it, and Allow needs a workspace permission", () => {
  const api = consentApi(["offline_access", "people.read"]);

  return playApp({ url, api }, (play) =>
    Effect.gen(function* () {
      const allow = role("button", { name: "Allow" });

      const profile = role("checkbox", {
        name: "Allow everything under Your profile",
      });

      const people = role("checkbox", {
        name: "Allow everything under People",
      });

      const peopleFold = role("button", { name: /^People/u });

      yield* play.expect(allow).toBeDisabled(false);

      // Staying connected alone gives the app nothing to work with.
      yield* play.click(people);
      yield* play.expect(profile).toBeChecked();
      yield* play.expect(allow).toBeDisabled();

      yield* play.click(profile);
      yield* play.expect(profile).toBeChecked(false);
      yield* play.expect(people).toBeChecked(false);
      yield* play.expect(peopleFold).toHaveText(/0 of 1/u);
      yield* play.expect(allow).toBeDisabled();

      yield* play.click(people);
      yield* play.expect(peopleFold).toHaveText(/1 of 1/u);
      yield* play.expect(allow).toBeDisabled(false);
    })
  );
});

test("the consent screen warns plainly about admin.access", () => {
  const api = consentApi(["people.read", "admin.people", "admin.access"]);

  return playApp({ url, api }, (play) =>
    Effect.gen(function* () {
      const warning = role("note", { name: "Account takeover risk" });
      yield* play.expect(warning).toBeAbsent();

      // Allowing all of Administration allows it, and the warning says what that means.
      const administration = role("checkbox", {
        name: "Allow everything under Administration",
      });

      yield* play.click(administration);
      yield* play.expect(administration).toBeChecked();
      yield* play
        .expect(role("button", { name: /^Administration/u }))
        .toHaveText(/2 of 2/u);
      yield* play
        .expect(warning)
        .toHaveText(/Full control over people's access/u);
      yield* play.expect(warning).toHaveText(/take over their accounts/u);

      yield* play.click(role("button", { name: "Deny" }));
      expect(api.bodies("POST", `/api/oidc/consent/${requestId}`)).toEqual([
        { approved: false },
      ]);
      expect(location.href).toBe(`${callback}?error=access_denied`);
    })
  );
});
