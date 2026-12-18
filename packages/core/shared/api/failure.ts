import { Schema } from "effect";
import { HttpApiSchema } from "effect/http-api";

/**
 * Every failed call answers `{ ok: false, error: { code, message } }`: a stable
 * code and a sentence a person can read. The status follows from the code,
 * so each code is its own Schema and the server's encoder picks the right one.
 */
export const apiFailureStatus = {
  BAD_REQUEST: 400,
  WEBAUTHN_FAILED: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  NOT_READY: 409,
  TOO_LARGE: 413,
  UNPROCESSABLE: 422,
  UPGRADE_REQUIRED: 426,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  BAD_GATEWAY: 502,
  UNAVAILABLE: 503,
} as const;

export type ApiFailureCode = keyof typeof apiFailureStatus;

const failure = <C extends ApiFailureCode>(code: C) =>
  Schema.Struct({
    ok: Schema.Literal(false),
    error: Schema.Struct({
      code: Schema.Literal(code),
      message: Schema.String,
    }),
  }).pipe(HttpApiSchema.status(apiFailureStatus[code]));

/** Pass as an endpoint's `error`. */
export const ApiFailure = [
  failure("BAD_REQUEST"),
  failure("WEBAUTHN_FAILED"),
  failure("UNAUTHORIZED"),
  failure("FORBIDDEN"),
  failure("NOT_FOUND"),
  failure("CONFLICT"),
  failure("NOT_READY"),
  failure("TOO_LARGE"),
  failure("UNPROCESSABLE"),
  failure("UPGRADE_REQUIRED"),
  failure("RATE_LIMITED"),
  failure("INTERNAL_ERROR"),
  failure("BAD_GATEWAY"),
  failure("UNAVAILABLE"),
] as const;

export type ApiFailure = (typeof ApiFailure)[number]["Type"];

/** The failure body for a code, as handlers return it. */
export function apiFailure(code: ApiFailureCode, message: string) {
  // SAFETY: ApiFailure has one member per code, each with that code's literal;
  // TypeScript can't pick it from a `code` typed as the whole union.
  return { ok: false, error: { code, message } } as ApiFailure;
}
