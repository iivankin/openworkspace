import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Switch } from "effect/ui/kit";
import { Download, ExternalLink, KeyRound, TriangleAlert } from "lucide";

import type {
  AdminOidcProvider,
  AdminSamlProvider,
  AdminTeam,
  ScopeInfo,
} from "../../../shared/api/groups/admin-people.ts";
import { identityScopes, isOidcScopeName } from "../../../shared/oidc.ts";
import { Icon } from "../../components/icon.ts";
import type { HostShared } from "../../modules/contract.ts";
import { Chip } from "../../ui/blocks.ts";
import { CopyButton } from "../../ui/copy-button.ts";
/**
 * View functions the app wizard and the app page share: what to give the
 * app (with Copy buttons), who may sign in, scopes, switches. Stateless:
 * the components pass values and messages in.
 */
import { dateLocale } from "../../ui/date-locale.ts";
import type { AccessTeamDraft, testSignIn } from "./app-form.ts";
import {
  accessTeamOrder,
  allIdentityScopes,
  describeAccess,
  identityScopeDescriptions,
  toggledScopes,
} from "./app-form.ts";

type Content<M> = View.Content<M, HostShared>;

/** A labelled value people paste into the app, with what else apps call it and a Copy button. */
const CopyRow = <M>(
  h: Html.H<M>,
  keyPrefix: string,
  label: string,
  value: string | null,
  hint?: string
) =>
  h.div
    .key(label)
    .class("copy-row")
    .children(
      h.div.class("grow").children(
        h.span.class("copy-label").children(label),
        h.span
          .class("copy-value code")
          .attr("title", value ?? undefined)
          .children(value ?? "—"),
        hint !== undefined && h.small(hint)
      ),
      value !== null &&
        CopyButton(h, {
          key: `${keyPrefix}-${label}`,
          props: { text: value, label: `Copy ${label}` },
        })
    );

const ProviderCard = <M>(
  h: Html.H<M>,
  options: {
    readonly description: string;
    readonly configured: boolean;
    readonly configurationError: string | null;
    readonly rows: readonly (Content<M> | false)[];
    readonly footer?: Content<M> | undefined;
  }
) =>
  h.section
    .class("group provider")
    .attr("aria-label", "Give these to the app")
    .children(
      h.header
        .class("card-head")
        .children(
          h.span.class("ic2").children(Icon(h, KeyRound)),
          h.div
            .class("grow")
            .children(
              h.b("Give these to the app"),
              h.small(options.description)
            ),
          options.configured ? null : Chip(h, "Not ready", "warn")
        ),
      options.configurationError !== null &&
        h.p
          .class("provider-error")
          .attr("role", "alert")
          .children(
            `${options.configurationError}. Sign-in won't work until the deployment sets it up.`
          ),
      h.div.class("copy-rows").children(options.rows),
      options.footer ?? null
    );

/**
 * What an OpenID Connect app needs from this workspace, with the other names
 * apps give each value. Most apps need only the issuer (or discovery URL),
 * client ID, and secret.
 */
export const OidcProviderDetails = <M>(
  h: Html.H<M>,
  options: {
    readonly provider: AdminOidcProvider;
    readonly clientId?: string;
    readonly clientType?: "public" | "confidential";
    readonly footer?: Content<M> | undefined;
  }
) => {
  const { provider } = options;

  const row = (label: string, value: string | null, hint?: string) =>
    CopyRow(h, "oidc", label, value, hint);

  return ProviderCard(h, {
    description:
      "Paste them into the app's single sign-on (OpenID Connect or OAuth) settings. Most apps need only the first four; the rest are for apps that ask for each URL.",
    configured: provider.configured,
    configurationError: provider.configurationError,
    rows: [
      options.clientId !== undefined &&
        row(
          "Client ID",
          options.clientId,
          "Also called the application ID or app ID."
        ),
      options.clientType === "confidential" &&
        row(
          "Client secret",
          null,
          "Shown only once, when it was made; it's stored only as a hash. Make a new one if it was lost."
        ),
      options.clientType === "public" &&
        row(
          "Client secret",
          null,
          "None. This app runs in the browser or on a phone and proves itself with PKCE."
        ),
      row(
        "Issuer",
        provider.issuer,
        "Also called the issuer URL, authority, provider URL, or domain."
      ),
      row(
        "Discovery URL",
        provider.discoveryUrl,
        "Also called the well-known, metadata, or OpenID configuration URL."
      ),
      row(
        "Authorization URL",
        provider.authorizationUrl,
        "Also called the auth or authorize endpoint, or login URL."
      ),
      row("Token URL", provider.tokenUrl, "Also called the token endpoint."),
      row(
        "Userinfo URL",
        provider.userinfoUrl,
        "Also called the user info, profile, or API URL."
      ),
      row(
        "JWKS URL",
        provider.jwksUrl,
        "Also called the keys, certificate, or JSON Web Key Set URL."
      ),
      row(
        "Sign-out URL",
        provider.endSessionUrl,
        "Also called the logout or end session URL. Optional."
      ),
    ],
    footer: options.footer,
  });
};

const certificateUrl = (format: "pem" | "cer") =>
  `/api/admin/saml-applications/idp-certificate?format=${format}`;

/** What a SAML app needs from this workspace, with the other names apps give each value. */
export const SamlProviderDetails = <M>(
  h: Html.H<M>,
  provider: AdminSamlProvider,
  /** The app's IdP-initiated sign-in link, where it allows one. */
  launchUrl: string | null = null
) => {
  const row = (label: string, value: string | null, hint?: string) =>
    CopyRow(h, "saml", label, value, hint);

  const download = (format: "pem" | "cer") =>
    provider.configured
      ? h.a
          .class("btn btn-quiet btn-sm")
          .attrs({ href: certificateUrl(format), download: "" })
          .children(Icon(h, Download), `Download .${format}`)
      : h.span
          .class("btn btn-quiet btn-sm")
          .attr("aria-disabled", "true")
          .children(Icon(h, Download), `Download .${format}`);

  const notes = [
    ".pem when the app wants text, .cer when it wants a file.",
    provider.certificateFingerprint === null
      ? ""
      : ` SHA-256 fingerprint ${provider.certificateFingerprint}.`,
    provider.certificateExpiresAt === null
      ? ""
      : ` Valid until ${new Date(provider.certificateExpiresAt).toLocaleDateString(dateLocale, { dateStyle: "medium" })}.`,
  ].join("");

  return ProviderCard(h, {
    description:
      "Paste them into the app's SAML single sign-on settings. If the app can read identity provider metadata, the metadata URL alone is enough.",
    configured: provider.configured,
    configurationError: provider.configurationError,
    rows: [
      row(
        "Metadata URL",
        provider.metadataUrl,
        "Also called the IdP metadata URL or federation metadata."
      ),
      row(
        "SSO URL",
        provider.ssoUrl,
        "Also called the sign-in URL, login URL, IdP SSO URL, or SAML 2.0 endpoint."
      ),
      row(
        "Entity ID",
        provider.entityId,
        "Also called the issuer, IdP entity ID, or identity provider identifier."
      ),
      row(
        "Certificate",
        provider.certificatePem,
        "Also called the X.509, signing, or IdP certificate. Copy the text, or download it below."
      ),
      launchUrl !== null &&
        row(
          "Sign-in link",
          launchUrl,
          "Put this on an intranet page or app launcher; it opens the app signed in."
        ),
    ],
    footer: h.div
      .class("provider-downloads")
      .children(download("pem"), download("cer"), h.small(notes)),
  });
};

/** A setting that is on or off, with a sentence saying what it does. */
export const SwitchRow = <M>(
  h: Html.H<M>,
  options: {
    readonly label: string;
    readonly detail: string;
    readonly checked: boolean;
    readonly disabled?: boolean;
    readonly onToggle: (checked: boolean) => M;
  }
) =>
  Switch(h, {
    props: { checked: options.checked, disabled: options.disabled ?? false },
    onToggle: ({ checked }) => options.onToggle(checked),
    view: (parts) =>
      h.label
        .class("switch-row")
        .children(
          h.span
            .class("grow")
            .children(h.b(options.label), h.small(options.detail)),
          parts
            .root(h.button.class("switch"))
            .children(parts.thumb(h.span.class("thumb")))
        ),
  });

/**
 * "Who can sign in?": the teams whose members may. When the app is told
 * people's teams, each team can be sent as another value, such as a role
 * name the app knows.
 */
export const WhoCanSignIn = <M>(
  h: Html.H<M>,
  options: {
    readonly teams: readonly AdminTeam[];
    readonly value: readonly AccessTeamDraft[];
    /** Whether the app is told which of these teams each person is in. */
    readonly sendTeams: boolean;
    readonly readOnly: boolean;
    readonly error?: string | undefined;
    /** A switch for sending teams (SAML); without it, `sendTeams` follows the groups scope. */
    readonly sendTeamsSwitch?: {
      readonly detail: string;
      readonly onToggle: (on: boolean) => M;
    };
    readonly onChange: (value: readonly AccessTeamDraft[]) => M;
  }
) => {
  if (options.readOnly) {
    return h.div.class("who").children(
      h.p.class("l").children("Who can sign in"),
      describeAccess(options.teams, options.value, options.sendTeams).map(
        (line) => h.p.key(line).children(line)
      ),
      h.small
        .class("help")
        .children(
          options.sendTeams
            ? "The app is told which of these teams each person is in."
            : "The app only learns who signed in, not their teams."
        )
    );
  }

  const chosen = new Map(options.value.map((item) => [item.teamId, item]));

  const toggle = (team: AdminTeam, checked: boolean) =>
    options.onChange(
      checked
        ? [...options.value, { teamId: team.id, sentAs: "" }]
        : options.value.filter((item) => item.teamId !== team.id)
    );

  const ordered = accessTeamOrder(options.teams);

  return (
    h.fieldset
      .class("who", options.error !== undefined && "bad")
      // A refused form focuses the first team in it.
      .attr("aria-invalid", options.error === undefined ? undefined : "true")
      .children(
        h.legend.class("l").children("Who can sign in?"),
        h.small
          .class("help")
          .children(
            "Members of the teams you pick. To let one person in, add them to a team."
          ),
        options.sendTeamsSwitch !== undefined &&
          h.div.class("group inset").children(
            SwitchRow(h, {
              label: "Send teams to the app",
              detail: `Give teams a value, such as a role name the app knows; the app receives the values of each person's teams. ${options.sendTeamsSwitch.detail}`,
              checked: options.sendTeams,
              onToggle: options.sendTeamsSwitch.onToggle,
            })
          ),
        options.value.length === 0 &&
          h.p
            .class("inline-warn")
            .children(
              Icon(h, TriangleAlert),
              "Nobody can sign in yet. Pick at least one team, or Everyone."
            ),
        h.div.class("group team-picks").children(
          ordered.length === 0
            ? h.p.class("empty-line").children("No teams yet")
            : ordered.map((team) => {
                const access = chosen.get(team.id);

                return h.div
                  .key(team.id)
                  .class("team-pick")
                  .children(
                    h.label.class("pick").children(
                      h.input
                        .attr("type", "checkbox")
                        .checked(access !== undefined)
                        .on("change", ({ checked }) => toggle(team, checked)),
                      h.span
                        .class("grow")
                        .children(
                          h.b(team.name),
                          h.small(
                            team.everyone
                              ? "Everyone with an active account"
                              : team.slug
                          )
                        )
                    ),
                    access !== undefined &&
                      options.sendTeams &&
                      h.input
                        .class("input sent-as code")
                        .attrs({
                          "aria-label": `${team.name}: sent to the app as`,
                          placeholder: "Value, e.g. editor",
                        })
                        .value(access.sentAs)
                        .on("input", ({ value }) =>
                          options.onChange(
                            options.value.map((item) =>
                              item.teamId === team.id
                                ? { ...item, sentAs: value }
                                : item
                            )
                          )
                        )
                  );
              })
        ),
        options.sendTeams &&
          h.small
            .class("help")
            .children(
              "The app receives the values of the teams each person is in. A team without a value isn't sent."
            ),
        options.error !== undefined &&
          h.span.class("err").attr("role", "alert").children(options.error)
      )
  );
};

/** "What the app may ask for": identity scopes, then the workspace's, which only administrators may give. */
export const ScopesField = <M>(
  h: Html.H<M>,
  options: {
    readonly value: readonly string[];
    readonly available: readonly ScopeInfo[];
    readonly admin: boolean;
    readonly disabled: boolean;
    readonly onChange: (value: readonly string[]) => M;
  }
) => {
  const workspace = options.available.filter((scope) =>
    isOidcScopeName(scope.id)
  );

  const order = [...allIdentityScopes, ...workspace.map((scope) => scope.id)];

  const box = (id: string, label: string, disabled: boolean, danger: boolean) =>
    h.label
      .key(id)
      .class("pick scope")
      .children(
        h.input
          .attr("type", "checkbox")
          .checked(options.value.includes(id))
          .disabled(options.disabled || disabled)
          .on("change", ({ checked }) =>
            options.onChange(toggledScopes(options.value, order, id, checked))
          ),
        h.span
          .class("grow")
          .children(
            h.b.class("code").children(id),
            h.small(label),
            danger && h.small.class("danger").children("Can take over accounts")
          )
      );

  return h.fieldset.class("scopes-field").children(
    h.legend.class("l").children("What the app may ask for (scopes)"),
    h.div
      .class("group scope-grid")
      .children(
        identityScopes.map((scope) =>
          box(
            scope,
            identityScopeDescriptions[scope],
            scope === "openid",
            false
          )
        )
      ),
    workspace.length > 0 &&
      h.div.class("group scope-grid").children(
        h.p
          .class("scope-note")
          .children(
            h.b("Workspace access"),
            h.small(
              `For apps that work with the workspace for the person, never beyond what that person may do themselves. People always approve it on the consent screen.${
                options.admin ? "" : " Only administrators can allow it."
              }`
            )
          ),
        workspace.map((scope) =>
          box(
            scope.id,
            scope.label,
            !options.admin && !options.value.includes(scope.id),
            scope.dangerous
          )
        )
      )
  );
};

/** A link that tries the app's sign-in, or how to try it when only the app can start it. */
export const TestSignIn = <M>(
  h: Html.H<M>,
  test: ReturnType<typeof testSignIn>,
  appLabel: string
) =>
  test === null
    ? h.p
        .class("help")
        .children(
          `Open ${appLabel} and choose its single sign-on option to try it.`
        )
    : h.div
        .class("test-sign-in")
        .children(
          h.a
            .class("btn btn-primary btn-sm")
            .attrs({ href: test.url, target: "_blank", rel: "noreferrer" })
            .children(Icon(h, ExternalLink), "Test sign-in"),
          h.small(test.hint)
        );

/** A folded area for settings most apps never need. */
export const Advanced = <M>(
  h: Html.H<M>,
  options: {
    readonly open: boolean;
    readonly onToggle: (open: boolean) => M;
    readonly body: Content<M>;
  }
) =>
  h.details
    .class("advanced")
    .open(options.open)
    .on("toggle", ({ open }) => options.onToggle(open))
    .children(
      h.summary.children(
        h.b("Advanced"),
        h.small("Only if the app's instructions mention these")
      ),
      h.div.class("advanced-body").children(options.body)
    );
