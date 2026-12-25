export class SamlError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 409 | 429 | 500 | 503 = 400
  ) {
    super(message);
    this.name = "SamlError";
  }
}

/** The app a request names isn't known here, or an administrator turned it off. */
export class SamlAppUnavailable extends SamlError {}

/** The person signing in isn't in a team that may use the app. */
export class SamlAccessRefused extends SamlError {}

/** The app asks for its answer at an address that isn't the one saved for it here. */
export class SamlAddressMismatch extends SamlError {}

export class SamlStatusError extends SamlError {
  constructor(
    message: string,
    readonly statusCode: string
  ) {
    super(message);
    this.name = "SamlStatusError";
  }
}

export function samlError(cause: unknown) {
  if (cause instanceof SamlError) return cause;
  console.error(cause);

  return new SamlError("The SAML identity provider failed", 500);
}
