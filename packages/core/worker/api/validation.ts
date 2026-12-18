import type { SchemaIssue } from "effect";
import { Effect, Predicate } from "effect";
import { HttpApiError } from "effect/http-api";

import { apiFailure } from "../../shared/api/failure";

const { HttpApiSchemaError } = HttpApiError;

/** The innermost property name of a path, as the zod validator named fields. */
function fieldLabel(path: readonly PropertyKey[]) {
  const field = path.findLast(Predicate.isString);

  if (!field) return null;

  const words = field
    .replaceAll(/([a-z])([A-Z])/gu, "$1 $2")
    .replaceAll(/[_-]/gu, " ")
    .toLowerCase();

  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

type Found = {
  readonly path: readonly PropertyKey[];
  readonly message: string;
  readonly plain: boolean;
};

/** The first failure in the tree, with its path and how it reads. */
function firstFailure(
  issue: SchemaIssue.Issue,
  path: readonly PropertyKey[]
): Found | null {
  switch (issue._tag) {
    case "Filter": {
      const { annotations } = issue.filter;
      const message = annotations?.message;

      if (Predicate.isString(message)) {
        return { path, message, plain: annotations?.["readable"] === "plain" };
      }

      return firstFailure(issue.issue, path);
    }

    case "Encoding": {
      return firstFailure(issue.issue, path);
    }

    case "Pointer": {
      return firstFailure(issue.issue, [...path, ...issue.path]);
    }

    case "Composite":
    case "AnyOf": {
      for (const inner of issue.issues) {
        const found = firstFailure(inner, path);

        if (found) return found;
      }

      return issue._tag === "AnyOf"
        ? { path, message: "Invalid input", plain: false }
        : null;
    }

    case "MissingKey": {
      return { path, message: "is required", plain: true };
    }

    case "InvalidValue": {
      // A filter that names its field (`{ path, issue: "Sentence" }`), as zod's refine with `path` did.
      const message = issue.annotations?.message;

      return Predicate.isString(message)
        ? { path, message, plain: false }
        : { path, message: "Invalid input", plain: false };
    }

    default: {
      return { path, message: "Invalid input", plain: false };
    }
  }
}

/** A readable sentence for a payload that didn't decode, e.g. "Name needs at least 2 characters". */
export function validationMessage(issue: SchemaIssue.Issue) {
  const found = firstFailure(issue, []);

  if (!found) return "The request is not valid";

  const label = fieldLabel(found.path);

  if (!label) return found.plain ? `Value ${found.message}` : found.message;

  return found.plain
    ? `${label} ${found.message}`
    : `${label}: ${found.message}`;
}

/**
 * Answers a request whose params, query or payload didn't decode as the
 * Hono app did: 400 BAD_REQUEST with a readable sentence, instead of
 * HttpApi's empty 400. Wrap a handler (or a middleware's inner effect).
 */
export const readableDecodeErrors = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.catchIf(
    effect,
    (error): error is E & HttpApiError.HttpApiSchemaError =>
      HttpApiSchemaError.is(error) &&
      error.kind !== "Body" &&
      error.kind !== "ResponseHeaders",
    (error) =>
      Effect.fail(
        apiFailure("BAD_REQUEST", validationMessage(error.cause.issue))
      )
  );
