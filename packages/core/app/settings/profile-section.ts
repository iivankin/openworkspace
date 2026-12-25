import { SessionUser } from "@open-workspace/core/shared/api";
import { Effect, Layer, Option, Predicate, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Button, ToastProvider } from "effect/ui/kit";

import { avatarImage, avatarPath } from "../../shared/avatar.ts";
import { Avatar } from "../components/avatar.ts";
import { SessionTag } from "../session/get-bootstrap.ts";
import { ActionFailed } from "../ui/action-failed.ts";
import { PageHeader } from "../ui/blocks.ts";
import { addToast } from "../ui/toast.ts";

export const ProfileMessage = UiSchema.TaggedEnum({
  ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  ClickedRemovePhoto: {},
  SucceededUploadAvatar: {},
  FailedUploadAvatar: { message: Schema.String },
  SucceededRemoveAvatar: {},
  FailedRemoveAvatar: { message: Schema.String },
});

const PhotoInput = Html.ref("PhotoInput", "input");

const unreachable =
  "Couldn't reach the workspace. Check your connection and try again.";

/** What /api/auth/avatar answers: `{ ok: true }`, or a refusal with its sentence. */
const AvatarAnswer = Schema.Struct({
  ok: Schema.optionalKey(Schema.Boolean),
  error: Schema.optionalKey(
    Schema.Struct({ message: Schema.optionalKey(Schema.String) })
  ),
});

const decodeAvatarAnswer = Schema.decodeUnknownOption(AvatarAnswer);

/** A body that isn't such an answer reads as a failure without a sentence. */
const noAnswer: typeof AvatarAnswer.Type = {};

/** POST or DELETE /api/auth/avatar (multipart stays on Hono): the API's own sentence on failure. */
const avatarRequest = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(request);

    const body = Option.getOrElse(
      decodeAvatarAnswer(yield* response.json),
      () => noAnswer
    );

    if (response.status >= 400 || body.ok !== true) {
      return yield* Effect.fail(body.error?.message ?? unreachable);
    }
  }).pipe(
    Effect.catch((error) =>
      Effect.fail(Predicate.isString(error) ? error : unreachable)
    )
  );

/** Uploads a new profile photo; the session (bootstrap) carries its id, so it refreshes. */
export class UploadAvatar extends Command.Service<UploadAvatar>()(
  "settings/UploadAvatar",
  {
    args: { file: Schema.instanceOf(File) },
    success: ProfileMessage,
    invalidates: () => [SessionTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const context = yield* Effect.context<HttpClient.HttpClient>();

      return ({ file }) => {
        const form = new FormData();
        form.set("file", file);

        return avatarRequest(
          HttpClientRequest.post("/api/auth/avatar").pipe(
            HttpClientRequest.bodyFormData(form)
          )
        ).pipe(
          Effect.provide(context),
          Effect.match({
            onSuccess: () => ProfileMessage.SucceededUploadAvatar(),
            onFailure: (message) =>
              ProfileMessage.FailedUploadAvatar({ message }),
          })
        );
      };
    })
  );
}

export class RemoveAvatar extends Command.Service<RemoveAvatar>()(
  "settings/RemoveAvatar",
  {
    args: {},
    success: ProfileMessage,
    invalidates: () => [SessionTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const context = yield* Effect.context<HttpClient.HttpClient>();

      return () =>
        avatarRequest(HttpClientRequest.delete("/api/auth/avatar")).pipe(
          Effect.provide(context),
          Effect.match({
            onSuccess: () => ProfileMessage.SucceededRemoveAvatar(),
            onFailure: (message) =>
              ProfileMessage.FailedRemoveAvatar({ message }),
          })
        );
    })
  );
}

/** Settings → Profile: how the workspace sees you, and your photo. */
export const ProfileSectionNoDeps = Html.component({
  name: "ProfileSection",
  props: Schema.Struct({ user: SessionUser }),
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  message: ProfileMessage,
  restore: false,
}).make({
  init: () => ({ error: null }),
  update: {
    ChoseFiles: ($, { files: [file] }) => {
      if (file === undefined) return $.model;

      if (file.size > avatarImage.maxBytes) {
        return $.evolve({ error: "Choose an image up to 2 MB." });
      }

      return $.evolve({ error: null }).run(UploadAvatar.make({ file }));
    },
    ClickedRemovePhoto: ($) =>
      $.evolve({ error: null }).run(RemoveAvatar.make({})),
    SucceededUploadAvatar: ($) =>
      $.send(ToastProvider, addToast("avatar", "Photo updated")),
    FailedUploadAvatar: ($, { message }) => $.evolve({ error: message }),
    // Remove goes with the photo: focus moves to choosing another.
    SucceededRemoveAvatar: ($) =>
      $.send(ToastProvider, addToast("avatar", "Photo removed")).run(
        HtmlCommand.focus(PhotoInput, () => Component.noop)
      ),
    FailedRemoveAvatar: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const { user } = h.props;
    const uploading = h.isRunning(UploadAvatar);
    const removing = h.isRunning(RemoveAvatar);
    const busy = uploading || removing;
    const hasPhoto = user.avatarId !== null;

    return h.div.class("settings-section").children(
      PageHeader(h, "Profile", "How people in your workspace see you."),
      h.section.class("card3").children(
        model.error !== null &&
          ActionFailed(h, {
            title: "The photo wasn't changed",
            message: model.error,
          }),
        h.header.children(
          Avatar(h, {
            name: user.name,
            src:
              user.avatarId === null
                ? null
                : avatarPath(user.id, user.avatarId, 256),
            size: "lg",
            alt: "Profile photo",
          }),
          h.div
            .class("grow")
            .children(
              h.b(user.name),
              h.small(user.role === "admin" ? "Administrator" : "Member")
            ),
          h.div.class("fact-actions").children(
            hasPhoto &&
              Button(h, {
                props: { disabled: busy, focusableWhenDisabled: true },
                onPress: ProfileMessage.ClickedRemovePhoto(),
              })
                .class("link link-danger")
                .children(removing ? "Removing…" : "Remove"),
            // A label around a hidden file input is the button: the browser opens the picker.
            h.label
              .class("link", busy && "disabled")
              .attr("title", "JPEG, PNG, WebP or GIF, up to 2 MB")
              .children(
                uploading
                  ? "Uploading…"
                  : hasPhoto
                    ? "Change photo"
                    : "Upload photo",
                h.input
                  .ref(PhotoInput)
                  .class("visually-hidden")
                  .attrs({ type: "file", accept: avatarImage.types.join(",") })
                  .disabled(busy)
                  .value("")
                  .on("change", ({ files }) =>
                    ProfileMessage.ChoseFiles({ files })
                  )
              )
          )
        )
      )
    );
  },
});

export const ProfileSection = ProfileSectionNoDeps.pipe(
  Component.provide(Layer.mergeAll(UploadAvatar.layer, RemoveAvatar.layer))
);
