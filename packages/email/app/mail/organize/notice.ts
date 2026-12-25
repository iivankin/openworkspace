/** What the organize tabs share: the line under a form that says how it went. */
import { dateLocale } from "@open-workspace/core/ui/date-locale";
import { Schema } from "effect";
import type { Html } from "effect/ui/html";

export const dateFormat = new Intl.DateTimeFormat(dateLocale, {
  dateStyle: "medium",
});

export const InlineNotice = <M>(
  h: Html.H<M>,
  notice: { readonly text: string; readonly tone: "ok" | "error" } | null
) =>
  notice &&
  h.p
    .class(notice.tone === "ok" ? "mx-tab-ok" : "mx-tab-error")
    .attr("role", notice.tone === "ok" ? "status" : "alert")
    .children(notice.text);

export const Notice = Schema.NullOr(
  Schema.Struct({ text: Schema.String, tone: Schema.Literals(["ok", "error"]) })
);
