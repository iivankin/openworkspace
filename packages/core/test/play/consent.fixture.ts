import type { ConsentRequest } from "../../shared/api/groups/identity.ts";
import { demoApi, sam, scopes } from "./demo.fixture.ts";

export const callback = "http://127.0.0.1:33418/callback";

export const requestId = "req_consent";

type ScopeId = keyof typeof scopes;

/**
 * The consent screen's request, as the server describes it for a
 * self-registered app ("Claude") asking an administrator for `asked` the
 * first time (`consentView`): in catalog order, administration unchecked.
 */
export function consentRequest(asked: readonly ScopeId[]) {
  const request: ConsentRequest = {
    id: requestId,
    clientName: "Claude",
    clientRegistration: "dynamic",
    clientHost: null,
    redirectHost: "127.0.0.1:33418",
    redirectElsewhere: false,
    scopes: Object.values(scopes)
      .filter((scope) => asked.includes(scope.id))
      .map((scope) => ({
        ...scope,
        required: scope.id === "openid",
        allowed: scope.id === "openid" || scope.group !== "administration",
        isNew: false,
      })),
    unavailableScopes: [],
    expiresAt: "2026-12-10T12:10:00.000Z",
  };

  return request;
}

/**
 * Sam's consent to "Claude" asking for `asked`. The server answers a
 * decision with where the app continues: its callback with a code, or with
 * `error=access_denied`.
 */
export function consentApi(asked: readonly ScopeId[]) {
  return demoApi(sam, {
    identity: {
      consent: () => ({ ok: true, request: consentRequest(asked) }),
      decideConsent: ({ payload }) => ({
        ok: true,
        redirectTo: payload.approved
          ? `${callback}?code=fixture-code`
          : `${callback}?error=access_denied`,
      }),
    },
  });
}
