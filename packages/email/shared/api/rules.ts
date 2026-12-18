/**
 * Payload checks whose failures read as the Hono app's zod validation did
 * (core's worker/lib/validator.ts): a built-in limit follows the field's name
 * ("Subject can be at most 998 characters"), a rule of our own follows a
 * colon ("To: Enter a valid email address"). Same as core's
 * shared/api/rules.ts, which its package doesn't export.
 */
import { Schema, SchemaTransformation } from "effect";

const plain = (message: string) => ({ message, readable: "plain" as const });

export const minLength = (min: number) =>
  Schema.isMinLength(
    min,
    plain(min <= 1 ? "is required" : `needs at least ${min} characters`)
  );

export const maxLength = (max: number) =>
  Schema.isMaxLength(max, plain(`can be at most ${max} characters`));

export const minItems = (min: number) =>
  Schema.isMinLength(min, plain(`needs at least ${min}`));

export const maxItems = (max: number) =>
  Schema.isMaxLength(max, plain(`can have at most ${max}`));

/** A rule of our own, with the sentence the old schema used. */
export const rule = <T>(predicate: (value: T) => boolean, message: string) =>
  Schema.makeFilter<T>((value) => predicate(value), { message });

/** A rule on a whole object that names one field, as zod's `refine(..., { path })`. */
export const ruleAt = <T>(
  path: string,
  predicate: (value: T) => boolean,
  message: string
) =>
  Schema.makeFilter<T>((value) =>
    predicate(value) ? undefined : { path: [path], issue: message }
  );

/** A string trimmed while decoding (zod's `.trim()`). */
export const TrimmedString = Schema.String.pipe(
  Schema.decodeTo(Schema.String, SchemaTransformation.trim())
);
