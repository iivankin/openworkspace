import { Option, Schema } from "effect";
import type { Component, View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { CircleAlert } from "lucide";

import { Brand } from "../components/brand.ts";
import { Icon } from "../components/icon.ts";
import type { HostShared } from "../modules/contract.ts";

/**
 * The screens around signing in (setup, invitation and recovery links,
 * another app's sign-in, consent, sign-out): one white card on the canvas,
 * the workspace's logo on top, an optional footnote under it.
 */
export const AccessCard = <M, C extends View.Children<M>>(
  h: Html.H<M>,
  options: {
    readonly logoUrl: string | null;
    /** A longer, left-aligned card (consent). */
    readonly wide?: boolean;
    readonly footnote?: string;
    readonly body: C;
  }
) =>
  h.main
    .class("signin")
    .children(
      h.div
        .class("access-col")
        .children(
          h.section
            .class(
              "signin-card",
              options.wide === true && "access-wide access-card-left"
            )
            .children(
              Brand(h, { logoUrl: options.logoUrl, size: 56 }),
              options.body
            ),
          options.footnote !== undefined &&
            h.p.class("access-foot").children(options.footnote)
        )
    );

/** The heading and the sentence under it. */
export const AccessHeading = <M>(h: Html.H<M>, title: string, lede?: string) =>
  h.header
    .class("access-head")
    .children(
      h.h1(title),
      lede !== undefined && h.p.class("lede").children(lede)
    );

/** A failed passkey prompt or request, next to the button that caused it. */
export const AccessAlert = <M>(h: Html.H<M>, message: string) =>
  h.p
    .class("access-alert")
    .attr("role", "alert")
    .children(Icon(h, CircleAlert), h.span(message));

/** The local demo is set apart from the real way in. */
export const DemoOption = <M>(
  h: Html.H<M>,
  button: View.Content<M, HostShared>
) =>
  h.div
    .class("access-demo")
    .children(
      h.span
        .class("access-rule")
        .attr("aria-hidden", "true")
        .children("Local development"),
      button
    );

/** The spinner while a link or request is checked. */
export const AccessLoading = <M>(h: Html.H<M>) =>
  h.div
    .class("access-loading")
    .attrs({ role: "status", "aria-label": "Loading" })
    .children(h.span.class("spinner"));

/**
 * A lazy sign-in screen's `fallback`: the spinner while its code loads, and
 * what didn't load if it failed to.
 */
export const accessFallback =
  <M>(h: Html.H<M>, what = "this page") =>
  (result: Component.Lazy.Result) =>
    h.main
      .class("signin")
      .children(
        result._tag === "Failure"
          ? h.section
              .class("signin-card")
              .children(
                h.h1(`Couldn't load ${what}`),
                h.p
                  .class("lede")
                  .children("Check your connection, then reload the page.")
              )
          : AccessLoading(h)
      );

/** Something that can't be used: why, and the way back in. */
export const AccessUnavailable = <M>(
  h: Html.H<M>,
  options: {
    readonly title: string;
    readonly detail: string;
    readonly action?: string;
  }
) => [
  AccessHeading(h, options.title, options.detail),
  h.a
    .class("btn btn-quiet btn-wide")
    .attr("href", "/")
    .children(options.action ?? "Go to sign-in"),
];

/** An API refusal (`{ ok: false, error: { message } }`) or a closed passkey prompt. */
const decodeFailure = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({
      ok: Schema.Literal(false),
      error: Schema.Struct({ message: Schema.String }),
    }),
    Schema.Struct({
      _tag: Schema.Literal("PasskeyFailed"),
      message: Schema.String,
    }),
  ])
);

/** What went wrong, in words for the person at the screen. */
export function accessFailure(cause: unknown) {
  return Option.match(decodeFailure(cause), {
    onNone: () =>
      "Couldn't reach the workspace. Check your connection and try again.",
    onSome: (failure) =>
      "error" in failure ? failure.error.message : failure.message,
  });
}
