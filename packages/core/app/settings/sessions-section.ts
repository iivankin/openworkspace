import { CoreApi } from "@open-workspace/core/shared/api";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiHttpApi, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Monitor, Smartphone } from "lucide";

import type { AccountSession } from "../../shared/api/groups/account.ts";
import { Icon } from "../components/icon.ts";
import { CoreClient } from "../services/core-client.ts";
import { SessionTag } from "../session/get-bootstrap.ts";
import { failureMessage } from "../session/sign-in-page.ts";
import { ActionFailed } from "../ui/action-failed.ts";
import {
  Chip,
  EmptyState,
  Group,
  LoadingRows,
  PageHeader,
  Row,
} from "../ui/blocks.ts";
import { ConfirmDialog } from "../ui/confirm-dialog.ts";
import { FailedLoad } from "../ui/failed-load.ts";
import { keepLoaded } from "../ui/keep-loaded.ts";
import { addToast } from "../ui/toast.ts";
import { GetSessions, SessionsTag } from "./account-queries.ts";
import {
  fullDate,
  sessionDevice,
  sessionLocation,
  shortDate,
} from "./format.ts";

const SessionsFailed = FailedLoad("settings/SessionsFailed", GetSessions);

/** DELETE /api/auth/sessions/:id. Revoking this browser's own session signs it out, so the session refreshes too. */
export class RevokeSession extends UiHttpApi.CommandService<RevokeSession>()(
  "settings/RevokeSession",
  {
    api: CoreApi,
    client: CoreClient,
    group: "account",
    endpoint: "revokeSession",
    invalidates: () => [SessionsTag, SessionTag],
  }
) {}

const Confirming = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  signedIn: Schema.String,
  current: Schema.Boolean,
});

export const SessionsMessage = UiSchema.TaggedEnum({
  ClickedRevoke: { session: Confirming },
  RequestedCloseRevokeDialog: {},
  ClickedConfirmRevoke: {},
  SucceededRevokeSession: { label: Schema.String, current: Schema.Boolean },
  FailedRevokeSession: { message: Schema.String },
});

/** Settings → Sessions: where you're signed in, and a way to sign a browser out. */
export const SessionsSectionNoDeps = Html.component({
  name: "SessionsSection",
  /** The time, to the minute, for the dates' years. */
  props: Schema.Struct({ now: Schema.Number }),
  model: Schema.Struct({
    confirming: Schema.NullOr(Confirming),
    error: Schema.NullOr(Schema.String),
  }),
  message: SessionsMessage,
  queries: { sessions: { query: GetSessions, args: () => ({}) } },
  restore: (model) => ({ ...model, confirming: null }),
}).make({
  init: () => ({ confirming: null, error: null }),
  update: {
    ClickedRevoke: ($, { session }) =>
      $.evolve({ confirming: session, error: null }),
    RequestedCloseRevokeDialog: ($) => $.evolve({ confirming: null }),
    ClickedConfirmRevoke: ($) => {
      const session = $.model.confirming;

      if (session === null) return $.model;

      return $.evolve({ confirming: null }).run(
        RevokeSession.make({ params: { id: session.id } }).pipe(
          Command.match({
            onSuccess: ({ current }) =>
              SessionsMessage.SucceededRevokeSession({
                label: session.label,
                current,
              }),
            onFailure: (error) =>
              SessionsMessage.FailedRevokeSession({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    // Revoking this browser's session signs it out: the shell shows sign-in.
    SucceededRevokeSession: ($, { current }) =>
      current
        ? $.model
        : $.send(ToastProvider, addToast("session-revoked", "Session revoked")),
    FailedRevokeSession: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const busy = h.isRunning(RevokeSession);

    return h.div.class("settings-section").children(
      PageHeader(
        h,
        "Sessions",
        "Where you're signed in. Revoke a session to sign that browser out."
      ),
      model.error !== null &&
        ActionFailed(h, {
          title: "The session wasn't revoked",
          message: model.error,
        }),
      AsyncResult.match(keepLoaded(h.queries.sessions), {
        onInitial: () => LoadingRows(h, 2),
        onFailure: () =>
          SessionsFailed(h, {
            key: "failed",
            props: { what: "your sessions" },
          }),
        onSuccess: ({ value }) =>
          value.sessions.length === 0
            ? EmptyState(h, {
                title: "No active sessions",
                detail: "Sign-ins on your browsers and apps show up here.",
              })
            : Group(h)
                .attr("aria-label", "Sessions")
                .children(
                  value.sessions.map((session) =>
                    sessionRow(h, session, busy, h.props.now)
                  )
                ),
      }),
      ConfirmDialog(h, {
        key: "revoke",
        open: model.confirming !== null,
        title: "Revoke session?",
        detail:
          model.confirming?.current === true
            ? "You will be signed out."
            : `${model.confirming?.label ?? "This browser"}, signed in ${model.confirming?.signedIn ?? ""}, will be signed out.`,
        confirm: "Revoke",
        danger: true,
        busy,
        onConfirm: SessionsMessage.ClickedConfirmRevoke(),
        onCancel: SessionsMessage.RequestedCloseRevokeDialog(),
      })
    );
  },
});

function sessionRow(
  h: Html.H<typeof SessionsMessage.Type>,
  session: AccountSession,
  busy: boolean,
  now: number
) {
  const device = sessionDevice(session.userAgent);

  const where = [sessionLocation(session.location), session.ipAddress]
    .filter((part) => part !== null)
    .join(", ");

  return Row(h, {
    key: session.id,
    lead: h.span
      .class("ic2")
      .children(Icon(h, device.mobile ? Smartphone : Monitor)),
    title: device.label,
    detail: h.span.class("session-detail").children(
      h.span(where),
      h.span(
        "Signed in ",
        h.time
          .attrs({
            datetime: session.createdAt,
            title: fullDate(session.createdAt),
          })
          .children(shortDate(session.createdAt, now)),
        ", expires ",
        h.time
          .attrs({
            datetime: session.expiresAt,
            title: fullDate(session.expiresAt),
          })
          .children(shortDate(session.expiresAt, now, { time: false }))
      )
    ),
    trail: h.div.class("row-trail").children(
      session.isCurrent && Chip(h, "This device", "ok"),
      h.button
        .class("link link-danger")
        .attrs({
          type: "button",
          "aria-label": `Revoke ${device.label}${session.isCurrent ? " (this session)" : ""}`,
          title: session.userAgent ?? undefined,
        })
        .disabled(busy)
        .on(
          "click",
          SessionsMessage.ClickedRevoke({
            session: {
              id: session.id,
              label: device.label,
              signedIn: shortDate(session.createdAt, now),
              current: session.isCurrent,
            },
          })
        )
        .children("Revoke")
    ),
  });
}

export const SessionsSection = SessionsSectionNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetSessions.layer, RevokeSession.layer).pipe(
      Layer.provide(CoreClient.layer)
    )
  )
);
