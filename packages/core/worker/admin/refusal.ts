import { Predicate } from "effect";

import { apiFailure } from "../../shared/api/failure";
import type { ApiFailure, ApiFailureCode } from "../../shared/api/failure";

/**
 * Administration's operations answer a result or a failure body
 * (`{ ok: false, error }`); the HttpApi handlers fail the call with it.
 */
export type Refused = ApiFailure;

export const refused = (code: ApiFailureCode, message: string) =>
  apiFailure(code, message);

/** A refusal one of the Hono helpers answered with (`apiError`), as a failure body. */
export async function refusalOf(response: Response) {
  // SAFETY: the Hono helpers refuse with `apiError`'s body,
  // `{ ok: false, error: { code, message } }`.
  return (await response.json()) as Refused;
}

export function isRefused<T>(value: T | Refused): value is Refused {
  return (
    Predicate.isObjectOrArray(value) && "ok" in value && value.ok === false
  );
}
