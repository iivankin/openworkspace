import { CoreApi } from "@open-workspace/core/shared/api";
import { UiHttpApi } from "effect/ui";

import { CoreClient } from "../services/core-client.ts";

/** GET /api/oidc/login/:id: the app an OIDC sign-in request is for. */
export class GetOidcLogin extends UiHttpApi.QueryService<GetOidcLogin>()(
  "identity/GetOidcLogin",
  {
    api: CoreApi,
    client: CoreClient,
    group: "identity",
    endpoint: "oidcLogin",
    staleTime: "1 minute",
  }
) {}

/** GET /api/saml/login/:id: the application a SAML sign-in request is for. */
export class GetSamlLogin extends UiHttpApi.QueryService<GetSamlLogin>()(
  "identity/GetSamlLogin",
  {
    api: CoreApi,
    client: CoreClient,
    group: "identity",
    endpoint: "samlLogin",
    staleTime: "1 minute",
  }
) {}

/** GET /api/oidc/consent/:id: who asks, where it returns to, and the scopes as people read them. */
export class GetConsent extends UiHttpApi.QueryService<GetConsent>()(
  "identity/GetConsent",
  {
    api: CoreApi,
    client: CoreClient,
    group: "identity",
    endpoint: "consent",
    staleTime: "Infinity",
  }
) {}

/** POST /api/oidc/consent/:id: allow some scopes, or deny. Answers where the app continues. */
export class DecideConsent extends UiHttpApi.CommandService<DecideConsent>()(
  "identity/DecideConsent",
  {
    api: CoreApi,
    client: CoreClient,
    group: "identity",
    endpoint: "decideConsent",
  }
) {}
