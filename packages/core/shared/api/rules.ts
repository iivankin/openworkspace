/**
 * Checks for request payloads whose failures read as the Hono app's zod
 * validation did (worker/lib/validator.ts): a built-in limit says what's
 * wrong after the field's name ("Name needs at least 2 characters"), a rule
 * of our own after a colon ("Permissions: Unknown permission"). The server
 * turns the first failure into a 400 BAD_REQUEST with that sentence
 * (worker/api/validation.ts); forms can run the same checks before sending.
 */
import { Schema, SchemaTransformation } from "effect";

/** Marks a check whose message follows the field's name without a colon. */
const plain = (message: string) => ({ message, readable: "plain" as const });

/** A string's length, after trimming when the schema trims. */
export const minLength = (min: number) =>
  Schema.isMinLength(
    min,
    plain(min <= 1 ? "is required" : `needs at least ${min} characters`)
  );

export const maxLength = (max: number) =>
  Schema.isMaxLength(max, plain(`can be at most ${max} characters`));

/** An array's length. */
export const minItems = (min: number) =>
  Schema.isMinLength(min, plain(`needs at least ${min}`));

export const maxItems = (max: number) =>
  Schema.isMaxLength(max, plain(`can have at most ${max}`));

/** A rule of our own, with the sentence the old schema used. */
export const rule = <T>(predicate: (value: T) => boolean, message: string) =>
  Schema.makeFilter<T>((value) => predicate(value), { message });

/** A string trimmed while decoding (zod's `.trim()`), then checked. */
export const TrimmedString = Schema.String.pipe(
  Schema.decodeTo(Schema.String, SchemaTransformation.trim())
);

/** Every value once (the old `uniqueStrings`). */
export const uniqueValues = rule<readonly string[]>(
  (values) => new Set(values).size === values.length,
  "Values must be unique"
);
