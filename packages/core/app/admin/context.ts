import { SessionUser } from "@open-workspace/core/shared/api";
import { Schema } from "effect";

import { AppRoute } from "../routes.ts";
import { dateLocale } from "../ui/date-locale.ts";

/** What a module's panel or section gets from Administration: the screen's context, as Schema props. */
export const AdminContext = Schema.Struct({
  route: AppRoute,
  path: Schema.String,
  search: Schema.String,
  /** The open dialog: the URL's `?dialog=`. */
  dialog: Schema.NullOr(Schema.String),
  origin: Schema.String,
  /** The time, to the minute (epoch milliseconds). */
  now: Schema.Number,
  user: SessionUser,
  workspaceName: Schema.NullOr(Schema.String),
  logoUrl: Schema.NullOr(Schema.String),
  /** Each module's slice of /api/bootstrap, by module name. */
  seeds: Schema.Record(Schema.String, Schema.Unknown),
});

export type AdminContext = typeof AdminContext.Type;

/** A server refusal's sentence, or what to do when the workspace couldn't be reached. */
export { failureMessage } from "../session/sign-in-page.ts";

const dateFormat = new Intl.DateTimeFormat(dateLocale, { dateStyle: "medium" });

const dateTimeFormat = new Intl.DateTimeFormat(dateLocale, {
  dateStyle: "medium",
  timeStyle: "short",
});

export const formatDate = (value: string | number) =>
  dateFormat.format(new Date(value));

export const formatDateTime = (value: string | number) =>
  // "1:01 AM" stays on one line.
  dateTimeFormat.format(new Date(value)).replace(/\s(?=[AP]M$)/iu, "\u00A0");
