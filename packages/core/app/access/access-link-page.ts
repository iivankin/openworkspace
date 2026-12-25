import { CoreApi } from "@open-workspace/core/shared/api";
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  Command,
  Component,
  Head,
  Router,
  UiHttpApi,
  UiSchema,
} from "effect/ui";
import { Html } from "effect/ui/html";
import { KeyRound, RotateCw } from "lucide";

import { Icon } from "../components/icon.ts";
import { AppRoute } from "../routes.ts";
import { CoreClient } from "../services/core-client.ts";
import { SessionTag } from "../session/get-bootstrap.ts";
import { Passkeys } from "../session/passkeys.ts";
import {
  AccessAlert,
  AccessCard,
  AccessHeading,
  AccessLoading,
  AccessUnavailable,
  accessFailure,
} from "./access-card.ts";

const AccessLinkKind = Schema.Literals(["invitation", "recovery"]);

type AccessLinkKind = typeof AccessLinkKind.Type;

/** GET /api/auth/invitation/:token: who the invitation is for. */
export class GetInvitation extends UiHttpApi.QueryService<GetInvitation>()(
  "access/GetInvitation",
  {
    api: CoreApi,
    client: CoreClient,
    group: "access",
    endpoint: "invitation",
    staleTime: "1 minute",
  }
) {}

/** GET /api/auth/recovery/:token: whose account the link recovers. */
export class GetRecoveryLink extends UiHttpApi.QueryService<GetRecoveryLink>()(
  "access/GetRecoveryLink",
  {
    api: CoreApi,
    client: CoreClient,
    group: "access",
    endpoint: "recovery",
    staleTime: "1 minute",
  }
) {}

/** What an invitation or a recovery link's page says. */
type AccessLinkCopy = {
  readonly title: (name: string) => string;
  readonly lede: string;
  readonly button: string;
  readonly unavailable: string;
  readonly unavailableDetail: string;
  readonly checkFailed: string;
};

const copy = {
  invitation: {
    title: (name: string) => `Welcome, ${name}`,
    lede: "You've been invited to this workspace. Save a passkey to finish setting up your account; you'll use it every time you sign in.",
    button: "Register passkey",
    unavailable: "Invitation unavailable",
    unavailableDetail:
      "This invitation is invalid, expired, or already used. Ask the person who invited you for a new link.",
    checkFailed: "Couldn't check the invitation",
  },
  recovery: {
    title: (name: string) => `Recover access, ${name}`,
    lede: "Save a new passkey for your account. It replaces your old passkeys, signs you out everywhere else and removes your app passwords.",
    button: "Register replacement passkey",
    unavailable: "Recovery link unavailable",
    unavailableDetail:
      "This recovery link is invalid, expired, or already used. Ask an administrator for a new one.",
    checkFailed: "Couldn't check the recovery link",
  },
} as const satisfies Record<AccessLinkKind, AccessLinkCopy>;

export const AccessLinkMessage = UiSchema.TaggedEnum({
  ClickedRegister: {},
  ClickedRetry: {},
  SucceededRegisterPasskey: {},
  FailedRegisterPasskey: { message: Schema.String },
  SignedIn: {},
});

/**
 * Redeems the link: passkey options for the link's account, the browser's
 * prompt, verify. Signs the person in, so the session refreshes.
 */
export class RedeemAccessLink extends Command.Service<RedeemAccessLink>()(
  "access/RedeemAccessLink",
  {
    args: { kind: AccessLinkKind, token: Schema.String },
    success: AccessLinkMessage,
    invalidates: () => [SessionTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* CoreClient;
      const passkeys = yield* Passkeys;

      return ({ kind, token }) =>
        Effect.gen(function* () {
          const params = { token };

          const begin =
            kind === "invitation"
              ? yield* client.access.invitationOptions({ params })
              : yield* client.access.recoveryOptions({ params });

          const response = yield* passkeys.register(begin);
          const payload = { challengeId: begin.challengeId, response };

          return kind === "invitation"
            ? yield* client.access.invitationVerify({ params, payload })
            : yield* client.access.recoveryVerify({ params, payload });
        }).pipe(
          Effect.match({
            onSuccess: () => AccessLinkMessage.SucceededRegisterPasskey(),
            onFailure: (error) =>
              AccessLinkMessage.FailedRegisterPasskey({
                message: accessFailure(error),
              }),
          })
        );
    })
  );
}

/** Looks the link up again after a failed check. */
const RecheckLink = Command.make(
  "access/RecheckLink",
  { args: { kind: AccessLinkKind, token: Schema.String } },
  ({ kind, token }) =>
    (kind === "invitation"
      ? GetInvitation.invalidate({ params: { token } })
      : GetRecoveryLink.invalidate({ params: { token } })
    ).pipe(Effect.as(Component.noop))
);

const AppNavigation = Router.navigable(AppRoute);
const goHome = () => AppNavigation.Home.replace().pipe(Command.asNoop);

/** A refusal whose code says the link doesn't exist. */
const isNotFound = Schema.is(
  Schema.Struct({ error: Schema.Struct({ code: Schema.Literal("NOT_FOUND") }) })
);

/** 404: the link leads nowhere. Anything else: the check itself failed. */
const isMissing = (result: AsyncResult.Failure<unknown, unknown>) =>
  Option.exists(AsyncResult.error(result), isNotFound);

export const AccessLinkPageNoDeps = Html.component({
  name: "AccessLinkPage",
  props: Schema.Struct({
    kind: AccessLinkKind,
    token: Schema.String,
    /** Who is signed in here already. */
    userName: Schema.NullOr(Schema.String),
    logoUrl: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    submitting: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    /** Who was signed in as it opened: the link is another person's, or one they used already. */
    visitor: Schema.NullOr(Schema.String),
  }),
  message: AccessLinkMessage,
  queries: {
    invitation: {
      query: GetInvitation,
      args: ({ props }) =>
        props.kind === "invitation" && props.userName === null
          ? { params: { token: props.token } }
          : undefined,
    },
    recovery: {
      query: GetRecoveryLink,
      args: ({ props }) =>
        props.kind === "recovery"
          ? { params: { token: props.token } }
          : undefined,
    },
  },
  restore: false,
}).make({
  init: ({ props }) => ({
    submitting: false,
    error: null,
    visitor: props.userName,
  }),
  onPropsChange: (props, previous) =>
    props.userName !== null && previous.userName === null
      ? AccessLinkMessage.SignedIn()
      : undefined,
  update: {
    ClickedRegister: ($) =>
      $.model.submitting
        ? $.model
        : $.evolve({ submitting: true, error: null }).run(
            RedeemAccessLink.make({ kind: $.props.kind, token: $.props.token })
          ),
    ClickedRetry: ($) =>
      $.run(RecheckLink.make({ kind: $.props.kind, token: $.props.token })),
    // The session refreshes; `SignedIn` follows and goes home, unless there was a session already.
    SucceededRegisterPasskey: ($) =>
      $.model.visitor === null ? $.model : $.run(goHome()),
    FailedRegisterPasskey: ($, { message }) =>
      $.evolve({ submitting: false, error: message }),
    SignedIn: ($) => $.run(goHome()),
  },
  head: ({ props }) => [
    Head.title(
      props.kind === "invitation" ? "Accept invitation" : "Recover access"
    ),
  ],
  view: (h, model) => {
    const text = copy[h.props.kind];
    const { visitor } = model;

    // An invitation makes a new account: nothing to do with it as someone here already.
    if (h.props.kind === "invitation" && visitor !== null) {
      return AccessCard(h, {
        logoUrl: h.props.logoUrl,
        body: AccessUnavailable(h, {
          title: `You're signed in as ${visitor}`,
          detail:
            "This invitation sets up a new account. To accept it for someone else, sign out first, or open the link in another browser.",
          action: "Go to OpenWorkspace",
        }),
      });
    }

    const preview =
      h.props.kind === "invitation" ? h.queries.invitation : h.queries.recovery;

    const body = AsyncResult.match(preview, {
      onInitial: () => [AccessLoading(h)],
      onFailure: (failure) =>
        isMissing(failure)
          ? AccessUnavailable(h, {
              title: text.unavailable,
              detail: text.unavailableDetail,
              ...(visitor !== null && { action: "Go to OpenWorkspace" }),
            })
          : [
              AccessHeading(
                h,
                text.checkFailed,
                "Check your connection, then try this link again."
              ),
              h.button
                .class("btn btn-quiet btn-wide")
                .disabled(h.isRunning(RecheckLink))
                .on("click", AccessLinkMessage.ClickedRetry())
                .children(Icon(h, RotateCw), "Try again"),
            ],
      onSuccess: ({ value: { accessLink } }) => [
        AccessHeading(h, text.title(accessLink.name), text.lede),
        h.dl
          .class("access-fact")
          .children(h.dt("Your email address"), h.dd(accessLink.email)),
        visitor !== null &&
          visitor !== accessLink.name &&
          h.p
            .class("lede")
            .children(
              `You're signed in here as ${visitor}. Going on signs ${visitor} out of this browser.`
            ),
        h.button
          .class("btn btn-primary btn-wide")
          .disabled(model.submitting)
          .on("click", AccessLinkMessage.ClickedRegister())
          .children(
            Icon(h, KeyRound),
            model.submitting ? "Waiting for your passkey…" : text.button
          ),
        model.error !== null && AccessAlert(h, model.error),
      ],
    });

    return AccessCard(h, { logoUrl: h.props.logoUrl, body });
  },
});

export const AccessLinkPage = AccessLinkPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetInvitation.layer,
      GetRecoveryLink.layer,
      RedeemAccessLink.layer
    ).pipe(Layer.provide([CoreClient.layer, Passkeys.layerBrowser]))
  )
);
