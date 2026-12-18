/**
 * `@open-workspace/core/shared/api`: the core JSON API as an Effect HttpApi.
 * The Worker implements it; the browser app and modules derive typed
 * queries and Commands from it.
 */
export {
  AuthGroup,
  Bootstrap,
  BootstrapAccount,
  CoreApi,
  Done,
  LoginOptions,
  SessionGroup,
  SessionUser,
  SignedIn,
} from "./core-api.ts";

export { ApiFailure, apiFailure, apiFailureStatus } from "./failure.ts";

export type { ApiFailureCode } from "./failure.ts";

export { Authenticated, CurrentUser, OAuthScope } from "./auth.ts";

export { ReadableInput } from "./readable-input.ts";
