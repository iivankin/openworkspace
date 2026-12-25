import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import { Dialog } from "effect/ui/kit";

import { confirmPopup } from "./confirm-dialog.ts";

const GuardedDialogMessage = UiSchema.TaggedEnum({
  Dismissed: {},
  KeptEditing: {},
  Discarded: {},
  Hid: {},
});

const GuardedDialogEvents = UiSchema.TaggedEnum({ RequestedClose: {} });

/**
 * The kit's dialog, asking before Escape, a press outside or × drops what
 * was typed (`unsaved`). Its view gets the dialog's parts, `discard` for a
 * Cancel button, which says it already, and `ask` for `discardQuestion`.
 */
export const GuardedDialog = Html.component({
  name: "GuardedDialog",
  props: Schema.Struct({ open: Schema.Boolean, unsaved: Schema.Boolean }),
  model: Schema.Struct({ asking: Schema.Boolean }),
  message: GuardedDialogMessage,
  events: GuardedDialogEvents,
  restore: false,
}).make({
  init: () => ({ asking: false }),
  // Closed another way (saved, Back): opened again, it doesn't ask.
  onPropsChange: (props, previous) =>
    previous.open && !props.open ? GuardedDialogMessage.Hid() : undefined,
  update: {
    Dismissed: ($) =>
      $.props.unsaved
        ? $.evolve({ asking: true })
        : $.emit(GuardedDialogEvents.RequestedClose()),
    KeptEditing: ($) => $.evolve({ asking: false }),
    Discarded: ($) =>
      $.evolve({ asking: false }).emit(GuardedDialogEvents.RequestedClose()),
    Hid: ($) => $.evolve({ asking: false }),
  },
  parts: (p, model) => {
    const discard = p.part("button", (button) =>
      button
        .attr("type", "button")
        .on("click", GuardedDialogMessage.Discarded())
    );

    return p.child(Dialog, {
      props: { open: p.props.open },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => GuardedDialogMessage.Dismissed(),
        Settled: () => undefined,
      },
      parts: (dialog) =>
        p.child(Dialog, {
          props: {
            open: p.props.open && model.asking,
            // A question: answered, not dismissed by a press outside.
            disablePointerDismissal: true,
            // It covers a form as large as itself.
            forceRenderBackdrop: true,
          },
          onEmit: {
            RequestedOpen: () => undefined,
            RequestedClose: () => GuardedDialogMessage.KeptEditing(),
            Settled: () => undefined,
          },
          parts: (ask) => ({ dialog, ask, discard }),
        }),
    });
  },
});

type GuardedDialogParts = Component.Headless.Parts<typeof GuardedDialog>;

/** The question itself, for the end of a `GuardedDialog`'s view. */
export const discardQuestion = <M>(
  h: Html.H<M>,
  { ask, discard }: GuardedDialogParts
) =>
  confirmPopup(h, ask, {
    title: "Discard your changes?",
    detail: "What you entered here isn't saved.",
    cancel: "Keep editing",
    confirm: discard(h.button.class("btn btn-danger")).children(
      "Discard changes"
    ),
  });
