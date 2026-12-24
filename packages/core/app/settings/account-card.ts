import { SessionUser } from "@open-workspace/core/shared/api";
import { Clock, Effect, Layer, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { LogOut } from "lucide";

import { avatarPath } from "../../shared/avatar.ts";
import { Avatar } from "../components/avatar.ts";
import { forgetFinderHistory } from "../components/finder-history.ts";
import { Icon } from "../components/icon.ts";
import { clientModules } from "../modules/registry.ts";
import { CoreClient } from "../services/core-client.ts";
import { GetSignedOutAt, SessionTag } from "../session/get-bootstrap.ts";
import { failureMessage } from "../session/sign-in-page.ts";
import { PushDevice } from "./push-device.ts";

export const AccountCardMessage = UiSchema.TaggedEnum({
  ClickedSignOut: {},
  SucceededSignOut: { at: Schema.Number },
  FailedSignOut: { message: Schema.String },
});

/**
 * Signs out: this device stops getting the account's notifications, each
 * module cleans up (`beforeSignOut`, failures don't stop it), then the
 * session ends and the shell shows sign-in.
 */
export class SignOut extends Command.Service<SignOut>()("settings/SignOut", {
  args: {},
  success: AccountCardMessage,
  invalidates: () => [SessionTag, GetSignedOutAt],
  writes: (result) =>
    result._tag === "SucceededSignOut"
      ? [GetSignedOutAt.set({}, result.at)]
      : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* CoreClient;
      const push = yield* PushDevice;

      const modulesCleanUp = Effect.forEach(
        clientModules,
        (module) =>
          module.beforeSignOut === undefined
            ? Effect.void
            : Effect.tryPromise(module.beforeSignOut).pipe(
                Effect.catch((error) =>
                  Effect.sync(() =>
                    console.error(
                      `Module ${module.name} could not prepare for sign-out`,
                      error
                    )
                  )
                )
              ),
        { concurrency: "unbounded", discard: true }
      );

      return () =>
        Effect.all(
          [push.removeForSignOut, modulesCleanUp, forgetFinderHistory],
          {
            concurrency: "unbounded",
            discard: true,
          }
        ).pipe(
          Effect.andThen(client.auth.logout()),
          Effect.andThen(Clock.currentTimeMillis),
          Effect.match({
            onSuccess: (at) => AccountCardMessage.SucceededSignOut({ at }),
            onFailure: (error) =>
              AccountCardMessage.FailedSignOut({
                message: failureMessage(error),
              }),
          })
        );
    })
  );
}

/** Who is signed in, at the top of Settings, with the way out. */
export const AccountCardNoDeps = Html.component({
  name: "AccountCard",
  props: Schema.Struct({ user: SessionUser }),
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  message: AccountCardMessage,
  restore: false,
}).make({
  init: () => ({ error: null }),
  update: {
    ClickedSignOut: ($) => $.evolve({ error: null }).run(SignOut.make({})),
    // The session is gone: the shell shows sign-in in place of this screen.
    SucceededSignOut: ($) => $.model,
    FailedSignOut: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const { user } = h.props;
    const busy = h.isRunning(SignOut);

    return h.div.class("acct-mini").children(
      Avatar(h, {
        name: user.name,
        src:
          user.avatarId === null
            ? null
            : avatarPath(user.id, user.avatarId, 128),
      }),
      h.div
        .class("grow")
        .children(
          h.b(user.name),
          h.small(user.role === "admin" ? "Administrator" : "Member"),
          model.error !== null &&
            h.small.class("err").attr("role", "alert").children(model.error)
        ),
      h.button
        .class("link signout")
        .attr("type", "button")
        .disabled(busy)
        .on("click", AccountCardMessage.ClickedSignOut())
        .children(Icon(h, LogOut), busy ? "Signing out…" : "Sign out")
    );
  },
});

export const AccountCard = AccountCardNoDeps.pipe(
  Component.provide(
    SignOut.layer.pipe(
      Layer.provide([CoreClient.layer, PushDevice.layerBrowser])
    )
  )
);
