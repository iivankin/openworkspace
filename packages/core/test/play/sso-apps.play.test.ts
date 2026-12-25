import { expect, test } from "bun:test";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { follow, playApp } from "../../testing/play/app.ts";
import { kate } from "./demo.fixture.ts";
import {
  importedWiki,
  oidcClient,
  provisioningStatus,
  ssoApi,
} from "./sso.fixture.ts";

const { label, role } = HtmlLocator;
const { inside, text } = Locator;

/** Text anywhere in an element's own text, as Playwright's getByText(regex) does. */
const textMatching = (pattern: RegExp) =>
  Locator.make(`text ${pattern}`, (root) =>
    Locator.elements(root).filter(
      (node) =>
        pattern.test(Locator.textOf(node)) &&
        !Locator.elements(node)
          .slice(1)
          .some((child) => pattern.test(Locator.textOf(child)))
    )
  );

/**
 * The `<details>` whose summary starts with `name`. TestHost has no default
 * action for a summary click, so a test opens it as the browser reports it:
 * a `toggle` event.
 */
const disclosure = (name: string) =>
  Locator.make(`details "${name}"`, (root) =>
    Locator.elements(root).filter(
      (node) =>
        "tag" in node &&
        node.tag === "details" &&
        Locator.all(node, Locator.tag("summary")).some((summary) =>
          Locator.textOf(summary).startsWith(name)
        )
    )
  );

test("adds an OpenID Connect app and shows what to give it", () => {
  const { api } = ssoApi();

  return playApp({ url: "/admin/sso-applications", api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play
        .expect(role("heading", { name: "Single sign-on apps" }))
        .toExist();
      yield* follow(play, role("link", { name: "Add an app" }));
      yield* play.expect(role("heading", { name: "Add an app" })).toExist();

      const add = role("button", { name: "Add app" });
      // Nothing to add before the app's protocol is chosen.
      yield* play.expect(add).toBeDisabled();
      yield* play.click(role("radio", { name: /OpenID Connect/u }));
      yield* play.type(label("Name"), "Grafana");
      yield* play
        .expect(textMatching(/Also called the redirect URI, callback URL/u))
        .toExist();
      yield* play.type(label("Redirect URL"), "app.immich:///oauth-callback");
      yield* play.fire(disclosure("Advanced"), "toggle", { open: true });
      yield* play.type(
        label("Extra redirect URLs", { exact: false }),
        "https://grafana.example.com/login/generic_oauth"
      );

      // Nobody may sign in until a team is picked: the app isn't added without one.
      yield* play.expect(textMatching(/Nobody can sign in yet/u)).toExist();
      yield* play.click(add);
      yield* play.expect(text("Choose who may sign in")).toExist();
      yield* play.expect(role("heading", { name: "Add an app" })).toExist();
      expect(api.requests("POST", "/api/admin/oidc-clients")).toHaveLength(0);
      yield* play.click(role("checkbox", { name: /Customer care/u }));
      yield* play.expect(textMatching(/Nobody can sign in yet/u)).toBeAbsent();
      yield* play.click(add);

      // The secret is shown once, in a window that stays until it is closed.
      const secret = role("dialog", { name: "Copy the client secret" });
      yield* play.expect(inside(secret, textMatching(/^owsec_/u))).toExist();
      // Escape is the kit's own document listener, which TestHost doesn't run.
      yield* play.click(inside(secret, role("button", { name: "Done" })));
      yield* play.expect(secret).toBeAbsent();

      const details = role("region", { name: "Give these to the app" });
      yield* play
        .expect(inside(details, textMatching(/Shown only once/u)))
        .toExist();
      yield* play
        .expect(
          inside(
            details,
            textMatching(/\/\.well-known\/openid-configuration$/u)
          )
        )
        .toExist();
      yield* play
        .expect(inside(details, textMatching(/\/oauth\/token$/u)))
        .toExist();
      yield* play
        .expect(
          inside(
            details,
            textMatching(/Also called the issuer URL, authority/u)
          )
        )
        .toExist();
      yield* play
        .expect(role("link", { name: "Test sign-in" }))
        .toHaveAttribute("href", "https://grafana.example.com");
      yield* play.click(role("button", { name: "Open app settings" }));
      expect(browser.path()).toBe("/admin/sso-applications/cli_1");

      yield* play.expect(role("heading", { name: "Grafana" })).toExist();
      yield* play.expect(details).toExist();
      const testSignIn = role("link", { name: "Test sign-in" });
      yield* play
        .expect(testSignIn)
        .toHaveAttribute("href", "https://grafana.example.com");
      const save = role("button", { name: "Save changes" });
      yield* play.click(role("tab", { name: "Advanced" }));
      // The tab is the URL's, so a link opens it.
      expect(browser.url()).toBe("/admin/sso-applications/cli_1?tab=advanced");
      yield* play.type(label("Extra redirect URLs", { exact: false }), "");
      yield* play.click(save);
      yield* play.expect(text("Changes saved")).toExist();
      yield* play.click(role("tab", { name: "Overview" }));
      expect(browser.url()).toBe("/admin/sso-applications/cli_1");
      yield* play
        .expect(
          text("Open Grafana and choose its single sign-on option to try it.")
        )
        .toExist();
      yield* play.expect(testSignIn).toBeAbsent();
      yield* play.click(role("tab", { name: "Access" }));
      // Greyed, and still where the focus is.
      yield* play.expect(save).toHaveAttribute("aria-disabled", "true");
      yield* play.expect(text("Nothing to save yet.")).toExist();
      yield* play
        .expect(role("checkbox", { name: /Customer care/u }))
        .toBeChecked();

      const sendTeams = role("checkbox", { name: /^groups/u });
      yield* play.expect(sendTeams).toBeChecked(false);
      yield* play
        .expect(role("textbox", { name: /sent to the app as/u }))
        .toHaveCount(0);
      yield* play.click(sendTeams);
      // With the groups scope, each team can carry a value; only teams with one are sent.
      yield* play.click(role("checkbox", { name: /^Everyone/u }));
      yield* play
        .expect(textMatching(/A team without a value isn't sent/u))
        .toExist();
      yield* play.type(
        role("textbox", { name: "Customer care: sent to the app as" }),
        "Editor"
      );
      yield* play.type(
        role("textbox", { name: "Everyone: sent to the app as" }),
        "Viewer"
      );
      yield* play.click(save);
      yield* play.expect(text("Changes saved")).toExist();

      expect(api.bodies("PATCH", "/api/admin/oidc-clients/cli_1")).toEqual([
        { redirectUris: ["app.immich:///oauth-callback"] },
        {
          accessTeams: [
            { teamId: "team_demo_support", sentAs: "Editor" },
            { teamId: "team_everyone", sentAs: "Viewer" },
          ],
          allowedScopes: ["openid", "profile", "email", "groups"],
        },
      ]);
      yield* follow(play, role("link", { name: "Back to Apps" }));
      yield* play
        .expect(role("link", { name: /Grafana/u }))
        .toHaveText(/OIDC/u);
    })
  );
});

const wikiPath = `/admin/sso-applications/${importedWiki.id}`;

test("an app's refused addresses say so under their own fields", () => {
  const { api } = ssoApi();
  const redirects = /^Redirect URLs must start with/u;
  const origins = "Give each origin as https:// and a host, without a path";

  return playApp({ url: "/admin/sso-applications/new", api }, (play) =>
    Effect.gen(function* () {
      const advanced = disclosure("Advanced");
      const add = role("button", { name: "Add app" });
      // Found by role only while Advanced is open.
      const allowed = role("textbox", { name: /^Browser origins/u });

      yield* play.click(role("radio", { name: /OpenID Connect/u }));
      yield* play.type(label("Name"), "Grafana");
      yield* play.type(label("Redirect URL"), "http://grafana.example.com");
      yield* play.click(add);

      // The one to fix is above: Advanced stays closed.
      yield* play.expect(textMatching(redirects)).toHaveCount(1);
      yield* play.expect(allowed).toBeAbsent();

      yield* play.type(label("Redirect URL"), "https://grafana.example.com/cb");
      yield* play.expect(textMatching(redirects)).toBeAbsent();
      yield* play.fire(advanced, "toggle", { open: true });
      yield* play.type(allowed, "https://grafana.example.com/app");
      yield* play.fire(advanced, "toggle", { open: false });
      yield* play.click(add);
      yield* play.expect(allowed).toHaveAttribute("aria-invalid", "true");
      yield* play.expect(text(origins)).toExist();
      expect(api.requests("POST", "/api/admin/oidc-clients")).toHaveLength(0);
    })
  );
});

test("edits a disabled imported app before assigning access", () => {
  const { api } = ssoApi({ oidcClients: [importedWiki] });

  return playApp({ url: wikiPath, api }, (play) =>
    Effect.gen(function* () {
      const toggle = role("switch", { name: "Allow sign-in to this app" });

      // Read first: the name and redirect URL change in Edit.
      const signIn = role("region", { name: "Sign-in" });
      const dialog = role("dialog", { name: "Edit sign-in" });
      yield* play.expect(toggle).toBeDisabled();
      yield* play.click(inside(signIn, role("button", { name: "Edit" })));
      yield* play.type(
        inside(dialog, label("Redirect URL")),
        "https://wiki.example.test/login"
      );
      yield* play.type(inside(dialog, label("Name")), "Renamed wiki");
      yield* play.click(
        inside(dialog, role("button", { name: "Save changes" }))
      );
      yield* play.expect(text("Changes saved")).toExist();
      yield* play.expect(dialog).toBeAbsent();
      yield* play.expect(role("heading", { name: "Renamed wiki" })).toExist();
      expect(
        api.bodies("PATCH", `/api/admin/oidc-clients/${importedWiki.id}`)
      ).toEqual([
        {
          name: "Renamed wiki",
          redirectUris: ["https://wiki.example.test/login"],
        },
      ]);
      yield* play
        .expect(signIn)
        .toHaveText(/https:\/\/wiki\.example\.test\/login/u);
      yield* play.expect(toggle).toBeChecked(false);

      yield* play.click(role("tab", { name: "Access" }));
      yield* play.click(role("checkbox", { name: /^Everyone/u }));
      // Not saved yet: still nobody to let in.
      yield* play.expect(toggle).toBeDisabled();
      yield* play.click(role("button", { name: "Save changes" }));
      yield* play.click(toggle);
      yield* play.expect(toggle).toBeChecked();
    })
  );
});

/** "Wiki" with sign-in on for Customer care. */
const openWiki = oidcClient("cli_wiki", {
  name: "Wiki",
  redirectUris: ["https://wiki.example.test/callback"],
  accessTeams: [{ teamId: "team_demo_support", sentAs: null }],
});

const openWikiPath = `/admin/sso-applications/${openWiki.id}`;

test("Edit sign-in leaves what the tabs haven't saved alone", () => {
  const { api } = ssoApi({ oidcClients: [openWiki] });

  return playApp({ url: openWikiPath, api }, (play) =>
    Effect.gen(function* () {
      const everyone = role("checkbox", { name: /^Everyone/u });
      const dialog = role("dialog", { name: "Edit sign-in" });
      const name = inside(dialog, label("Name"));
      const save = role("button", { name: "Save changes" });
      const unsaved = text("You have unsaved changes.");

      const edit = Effect.gen(function* () {
        yield* play.click(role("tab", { name: "Overview" }));
        yield* play.click(
          inside(
            role("region", { name: "Sign-in" }),
            role("button", { name: "Edit" })
          )
        );
      });

      yield* play.click(role("tab", { name: "Access" }));
      yield* play.click(everyone);

      // Cancel drops only what was typed in the dialog.
      yield* edit;
      yield* play.type(name, "Not this");
      yield* play.click(inside(dialog, role("button", { name: "Cancel" })));
      yield* play.click(role("tab", { name: "Access" }));
      yield* play.expect(everyone).toBeChecked();
      yield* play.expect(unsaved).toExist();
      yield* edit;
      yield* play.expect(name).toHaveValue("Wiki");

      // Save sends only the dialog's fields; the tab's wait for their own.
      yield* play.type(name, "Handbook");
      yield* play.click(inside(dialog, save));
      yield* play.expect(dialog).toBeAbsent();
      yield* play.expect(role("heading", { name: "Handbook" })).toExist();
      yield* play.click(role("tab", { name: "Access" }));
      yield* play.expect(everyone).toBeChecked();
      yield* play.expect(unsaved).toExist();
      yield* play.click(save);
      yield* play.expect(text("Nothing to save yet.")).toExist();

      expect(
        api.bodies("PATCH", `/api/admin/oidc-clients/${openWiki.id}`)
      ).toEqual([
        { name: "Handbook" },
        {
          accessTeams: [
            { teamId: "team_demo_support", sentAs: null },
            { teamId: "team_everyone", sentAs: null },
          ],
        },
      ]);
    })
  );
});

test("a save refused for a field in another tab opens that tab", () => {
  const { api } = ssoApi({ oidcClients: [openWiki] });

  return playApp({ url: openWikiPath, api }, (play, browser) =>
    Effect.gen(function* () {
      const logout = label("Sign-out notification URL", { exact: false });
      const save = role("button", { name: "Save changes" });
      const path = `/api/admin/oidc-clients/${openWiki.id}`;

      yield* play.click(role("tab", { name: "Advanced" }));
      yield* play.type(logout, "http://wiki.example.test/logout");
      yield* play.click(role("tab", { name: "Access" }));
      yield* play.click(save);

      expect(browser.url()).toBe(`${openWikiPath}?tab=advanced`);
      yield* play.expect(logout).toHaveAttribute("aria-invalid", "true");
      yield* play
        .expect(text("The sign-out notification URL must start with https://"))
        .toExist();

      // The other way around: nobody may sign in any more.
      yield* play.type(logout, "https://wiki.example.test/logout");
      yield* play.click(role("tab", { name: "Access" }));
      yield* play.click(role("checkbox", { name: /Customer care/u }));
      yield* play.click(role("tab", { name: "Advanced" }));
      yield* play.click(save);

      expect(browser.url()).toBe(`${openWikiPath}?tab=access`);
      yield* play.expect(text("Choose who may sign in")).toExist();
      expect(api.requests("PATCH", path)).toHaveLength(0);
    })
  );
});

test("SCIM setup stays paused on a disabled app", () => {
  const { api } = ssoApi({ oidcClients: [importedWiki] });

  return playApp({ url: wikiPath, api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("tab", { name: "Provisioning" }));
      yield* play.type(
        label("SCIM base URL"),
        "https://wiki.example.test/scim/v2"
      );
      yield* play.type(label("Bearer token"), "fixture");
      yield* play.click(role("button", { name: "Set up provisioning" }));
      yield* play.expect(text("Sync paused while sign-in is off")).toExist();
      yield* play.expect(role("button", { name: "Sync now" })).toBeDisabled();
    })
  );
});

test("sync now follows provisioning through completion on the open tab", () => {
  const baseUrl = "https://wiki.example.test/scim/v2";
  const enabled = { ...importedWiki, enabled: true };
  const { api, provisioning } = ssoApi({ oidcClients: [enabled] });

  // A sync stays pending until the test finishes it; the stack tests cover the queue.
  api.answer({
    adminApps: {
      oidcSaveProvisioning: ({ params, payload }) => {
        provisioning.set(params.id, provisioningStatus(payload.baseUrl));

        return { ok: true };
      },
      oidcSyncProvisioning: ({ params }) => {
        const status = provisioning.get(params.id);

        if (status) provisioning.set(params.id, { ...status, syncing: true });

        return { ok: true };
      },
    },
  });

  return playApp({ url: wikiPath, api }, (play) =>
    Effect.gen(function* () {
      yield* play.click(role("tab", { name: "Provisioning" }));
      yield* play.type(label("SCIM base URL"), baseUrl);
      yield* play.type(label("Bearer token"), "scim-test");
      yield* play.click(role("button", { name: "Set up provisioning" }));

      const synced = text("In sync");
      const sync = role("button", { name: "Sync now" });
      yield* play.expect(synced).toExist();
      yield* play.click(sync);
      yield* play.expect(text("Sync in progress")).toExist();
      yield* play.expect(synced).toBeAbsent();
      yield* play.expect(sync).toBeDisabled();

      // The sync finishes on the server; the open tab asks again while it runs.
      provisioning.set(enabled.id, provisioningStatus(baseUrl, { users: 12 }));
      yield* TestClock.adjust("3 seconds");
      yield* play.expect(synced).toExist();
      yield* play.expect(text("12")).toExist();
      yield* play.expect(sync).toBeDisabled(false);
    })
  );
});

const wikiMetadata =
  `<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="urn:example:wiki">` +
  `<md:SPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">` +
  `<md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>` +
  `<md:AssertionConsumerService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://wiki.example.test/saml/acs" index="0"/>` +
  `</md:SPSSODescriptor></md:EntityDescriptor>`;

test("adds a SAML app from pasted metadata and reopens it from its link", () => {
  const { api } = ssoApi();

  return playApp({ url: "/admin/sso-applications/new", api }, (play, browser) =>
    Effect.gen(function* () {
      yield* play.click(role("radio", { name: /^SAML/u }));
      yield* play.type(label("Name"), "Metadata wiki");
      yield* play.click(role("checkbox", { name: /^Everyone/u }));
      yield* play
        .expect(text("Paste the app's metadata URL or its XML"))
        .toExist();
      yield* play.click(role("button", { name: "Metadata XML" }));
      yield* play.type(label("Metadata XML"), wikiMetadata);
      yield* play.click(role("button", { name: "Fill in from metadata" }));
      // The server reads the metadata; the wizard fills in what it found.
      expect(
        api.bodies("POST", "/api/admin/saml-applications/parse-metadata")
      ).toEqual([{ xml: wikiMetadata }]);
      yield* play
        .expect(label("App's entity ID", { exact: false }))
        .toHaveValue("urn:example:wiki");
      yield* play
        .expect(label("App's ACS URL", { exact: false }))
        .toHaveValue("https://wiki.example.test/saml/acs");
      yield* play.click(role("button", { name: "Add app" }));
      yield* play
        .expect(role("heading", { name: "Metadata wiki added" }))
        .toExist();

      const details = role("region", { name: "Give these to the app" });
      yield* play
        .expect(inside(details, textMatching(/\/saml\/sso$/u)))
        .toExist();
      yield* play
        .expect(inside(details, textMatching(/BEGIN CERTIFICATE/u)))
        .toExist();
      yield* play
        .expect(inside(details, role("link", { name: "Download .pem" })))
        .toHaveAttribute("href", /idp-certificate\?format=pem$/u);
      yield* play
        .expect(inside(details, role("link", { name: "Download .cer" })))
        .toExist();
      yield* play
        .expect(role("link", { name: "Test sign-in" }))
        .toHaveAttribute("href", /\/saml\/launch\//u);
      // The same link, to put on an intranet page.
      yield* play
        .expect(inside(details, textMatching(/\/saml\/launch\/saml_\d+$/u)))
        .toExist();
      yield* play
        .expect(inside(details, role("button", { name: "Copy Sign-in link" })))
        .toExist();
      yield* play.click(role("button", { name: "Open app settings" }));
      yield* play.expect(role("heading", { name: "Metadata wiki" })).toExist();
      const path = browser.path();
      expect(path).toMatch(/^\/admin\/sso-applications\/saml_\d+$/u);

      yield* play.click(role("tab", { name: "Advanced" }));
      yield* play.click(role("button", { name: "Microsoft claim URIs" }));
      yield* play
        .expect(label("Email attribute", { exact: false }))
        .toHaveValue(
          "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress"
        );

      // Its own link opens it again.
      yield* follow(play, role("link", { name: "Back to Apps" }));
      yield* follow(play, role("link", { name: /Metadata wiki/u }));
      expect(browser.path()).toBe(path);
      yield* play.expect(role("heading", { name: "Metadata wiki" })).toExist();
      yield* play.expect(role("tab", { name: "Provisioning" })).toExist();

      // The SCIM token goes with the save it was typed for, and not again.
      const provisioning = `/api/admin/saml-applications/${path.split("/").at(-1)}/provisioning`;
      yield* play.click(role("tab", { name: "Provisioning" }));
      yield* play.type(
        label("SCIM base URL"),
        "https://wiki.example.test/scim/v2"
      );
      yield* play.type(label("Bearer token"), "scim-secret");
      yield* play.click(
        role("switch", { name: /^Sync changes to this application/u })
      );
      yield* play.click(role("button", { name: "Set up provisioning" }));
      yield* play.expect(text("Provisioning saved")).toExist();
      yield* play.expect(label("Bearer token")).toHaveValue("");
      yield* play.type(
        label("SCIM base URL"),
        "https://wiki.example.test/scim/v3"
      );
      yield* play.click(role("button", { name: "Save" }));
      expect(api.bodies("PUT", provisioning)).toEqual([
        {
          enabled: false,
          baseUrl: "https://wiki.example.test/scim/v2",
          token: "scim-secret",
        },
        { enabled: false, baseUrl: "https://wiki.example.test/scim/v3" },
      ]);
    })
  );
});

test("Enter in the metadata URL reads it, and a refusal opens Advanced", () => {
  const { api } = ssoApi();

  return playApp({ url: "/admin/sso-applications/new", api }, (play) =>
    Effect.gen(function* () {
      const advanced = disclosure("Advanced");
      const url = label("Metadata URL");
      // Found by role only while Advanced is open.
      const certificate = role("textbox", { name: /signing certificate/u });

      yield* play.click(role("radio", { name: /^SAML/u }));
      yield* play.type(url, "https://wiki.example.test/saml/metadata");
      yield* play.keydown(url, "Enter");
      expect(
        api.bodies("POST", "/api/admin/saml-applications/parse-metadata")
      ).toEqual([{ url: "https://wiki.example.test/saml/metadata" }]);
      yield* play
        .expect(label("App's entity ID", { exact: false }))
        .toHaveValue("urn:example:wiki");
      yield* play.expect(text("Give the app a name")).toBeAbsent();

      yield* play.type(label("Name"), "Signed wiki");
      yield* play.click(role("checkbox", { name: /^Everyone/u }));
      yield* play.fire(advanced, "toggle", { open: true });
      yield* play.click(
        role("switch", { name: /^Only accept signed requests/u })
      );
      yield* play.fire(advanced, "toggle", { open: false });
      yield* play.click(role("button", { name: "Add app" }));

      yield* play.expect(certificate).toHaveAttribute("aria-invalid", "true");
      expect(api.requests("POST", "/api/admin/saml-applications")).toHaveLength(
        0
      );
    })
  );
});

test("an app manager cannot let an app skip consent or reach mail", () => {
  const delegated = oidcClient("cli_delegated", {
    name: "Delegated wiki",
    accessTeams: [{ teamId: "team_everyone", sentAs: null }],
    redirectUris: ["https://wiki.example.com/callback"],
    allowedScopes: ["openid", "profile"],
  });

  // Kate may manage apps but is no administrator.
  const { api } = ssoApi({
    user: { ...kate, permissions: ["manage_apps"] },
    oidcClients: [delegated],
  });

  return playApp(
    { url: `/admin/sso-applications/${delegated.id}`, api },
    (play) =>
      Effect.gen(function* () {
        yield* play
          .expect(role("heading", { name: "Delegated wiki" }))
          .toExist();
        yield* play.click(role("tab", { name: "Access" }));
        yield* play
          .expect(role("checkbox", { name: /^people\.read/u }))
          .toBeDisabled();
        yield* play
          .expect(textMatching(/Only administrators can allow it/u))
          .toExist();
        yield* play.click(role("tab", { name: "Advanced" }));
        yield* play
          .expect(role("switch", { name: /Skip the consent screen/u }))
          .toBeDisabled();
        yield* play
          .expect(textMatching(/Only administrators can turn this on/u))
          .toExist();
      })
  );
});
