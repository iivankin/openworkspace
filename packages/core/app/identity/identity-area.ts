import { Component } from "effect/ui";

import "../styles/access.css";

import { accessFallback } from "../access/access-card.ts";
import type { AreaView, PublicAreaContext } from "../modules/area.ts";

/** RP-initiated logout's query parameters, as the logout page takes them. */
type LogoutParameters = {
  client_id?: string;
  id_token_hint?: string;
  post_logout_redirect_uri?: string;
  state?: string;
};

const IdentityLoginPage = Component.lazy("IdentityLoginPage", () =>
  import("./identity-login-page.ts").then((m) => m.IdentityLoginPage)
);

const ConsentPage = Component.lazy("ConsentPage", () =>
  import("./consent-page.ts").then((m) => m.ConsentPage)
);

const LogoutPage = Component.lazy("LogoutPage", () =>
  import("./logout-page.ts").then((m) => m.LogoutPage)
);

/**
 * Another app's sign-in through the workspace: the OIDC or SAML request to
 * confirm with a passkey, OIDC consent, and sign-out an app asked for.
 */
export const IdentityArea: AreaView<PublicAreaContext> = (h, context) => {
  const fallback = accessFallback(h);

  const { route } = context;

  switch (route._tag) {
    case "OidcLogin":
    case "SamlLogin": {
      return IdentityLoginPage(h, {
        key: `${route._tag}-${route.params.requestId}`,
        props: {
          protocol: route._tag === "OidcLogin" ? "oidc" : "saml",
          requestId: route.params.requestId,
          logoUrl: context.logoUrl,
          entry: context.entry,
        },
        fallback,
      });
    }

    case "OidcConsent": {
      return ConsentPage(h, {
        key: route.params.requestId,
        props: { requestId: route.params.requestId, logoUrl: context.logoUrl },
        fallback,
      });
    }

    case "OidcLogout": {
      const { client_id, id_token_hint, post_logout_redirect_uri, state } =
        route.search;

      // The parameters that are present, without keys for the absent ones.
      const request: LogoutParameters = {};

      if (client_id !== undefined) request.client_id = client_id;

      if (id_token_hint !== undefined) request.id_token_hint = id_token_hint;

      if (post_logout_redirect_uri !== undefined) {
        request.post_logout_redirect_uri = post_logout_redirect_uri;
      }

      if (state !== undefined) request.state = state;

      return LogoutPage(h, {
        props: {
          request,
          logoUrl: context.logoUrl,
        },
        fallback,
      });
    }

    default: {
      return h.main.class("signin");
    }
  }
};
