import {
  addToast,
  LoadFailed,
  LoadingRows,
  PageHeader,
} from "@open-workspace/core/ui";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { RadioGroup, ToastProvider } from "effect/ui/kit";

import { NoteOrder } from "../shared/api";
import {
  failureMessage,
  GetPreferences,
  NotesClient,
  SavePreferences,
} from "./api";

const orders = [
  {
    value: "newest",
    label: "Newest first",
    detail: "What you wrote last is on top.",
  },
  {
    value: "title",
    label: "By title",
    detail: "A to Z, for notes you look things up in.",
  },
] as const;

export const NotesSettingsMessage = UiSchema.TaggedEnum({
  PickedOrderRadio: { order: NoteOrder },
  SucceededSavePreferences: { order: NoteOrder },
  FailedSavePreferences: { message: Schema.String },
});

/**
 * Settings → Notes: how the app lists a person's notes, kept per account.
 * The pick shows at once (an optimistic patch) and saves.
 */
export const NotesSettingsNoDeps = Html.component({
  name: "NotesSettings",
  model: Schema.Null,
  message: NotesSettingsMessage,
  queries: { preferences: { query: GetPreferences, args: () => ({}) } },
}).make({
  init: () => null,
  update: {
    PickedOrderRadio: ($, { order }) =>
      $.run(
        SavePreferences.make({ payload: { order } }).pipe(
          Command.match({
            onSuccess: (saved) =>
              NotesSettingsMessage.SucceededSavePreferences({
                order: saved.order,
              }),
            onFailure: (error) =>
              NotesSettingsMessage.FailedSavePreferences({
                message: failureMessage(error),
              }),
          })
        )
      ),
    SucceededSavePreferences: ($, { order }) =>
      $.send(
        ToastProvider,
        addToast(
          "notes-order",
          order === "title"
            ? "Notes are listed by title"
            : "Newest notes come first"
        )
      ),
    FailedSavePreferences: ($, { message }) =>
      $.send(ToastProvider, addToast("notes-order", message, "error")),
  },
  view: (h) =>
    h.div.class("settings-section").children(
      PageHeader(h, "Notes", "How the Notes app lists what you wrote."),
      AsyncResult.match(h.queries.preferences, {
        onInitial: () => LoadingRows(h, 1),
        onFailure: () => LoadFailed(h, "your note settings"),
        onSuccess: ({ value: preferences }) =>
          RadioGroup(h, {
            key: "order",
            props: {
              value: preferences.order,
              items: orders.map(({ value }) => ({ value })),
            },
            onEmit: {
              Picked: ({ value }) =>
                value === "title" || value === "newest"
                  ? NotesSettingsMessage.PickedOrderRadio({ order: value })
                  : undefined,
            },
            view: (group) =>
              group
                .root(
                  h.div.class("notes-orders").attr("aria-label", "Order notes")
                )
                .children(
                  orders.map((order) =>
                    group
                      .radio({
                        element: h.button.key(order.value).class("notes-order"),
                        value: order.value,
                      })
                      .children(h.b(order.label), h.small(order.detail))
                  )
                ),
          }),
      })
    ),
});

export const NotesSettings = NotesSettingsNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetPreferences.layer, SavePreferences.layer).pipe(
      Layer.provide(NotesClient.layer)
    )
  )
);
