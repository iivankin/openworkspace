import type { Component, View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { AlertDialog } from "effect/ui/kit";
import type { Dialog } from "effect/ui/kit";

import { ActionFailed } from "./action-failed.ts";

/** A question's popup: the title, the sentence under it, and its two buttons. */
export const confirmPopup = <M>(
  h: Html.H<M>,
  dialog: Component.Headless.Parts<typeof Dialog>,
  options: {
    readonly title: string;
    readonly detail?: string | undefined;
    readonly error?: string | null | undefined;
    readonly cancel?: string;
    /** The button that goes on with it. */
    readonly confirm: View.Content<M>;
  }
) =>
  h.div.style({ display: "contents" }).children(
    dialog.portal(h.div)?.children(
      dialog.backdrop(h.div.class("backdrop")),
      dialog.viewport(h.div.class("viewport")).children(
        dialog
          .popup(h.div.class("dlg dlg-sm"))
          .attr("role", "alertdialog")
          .children(
            dialog.title(h.h3).children(options.title),
            options.detail !== undefined &&
              dialog.description(h.p.class("sub2")).children(options.detail),
            options.error != null &&
              ActionFailed(h, { message: options.error }),
            h.footer.children(
              dialog
                .close(h.button.class("btn btn-quiet"))
                .children(options.cancel ?? "Cancel"),
              options.confirm
            )
          )
      )
    )
  );

/**
 * Asks before something that can't be undone. The caller owns `open` and
 * gets `onConfirm`/`onCancel` messages. Destructive actions say what they
 * do on the button ("Remove passkey"), never "OK". A refusal (the server's
 * reason) goes in `error`, shown above the buttons.
 */
export const ConfirmDialog = <M>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly open: boolean;
    readonly title: string;
    readonly detail?: string;
    readonly confirm: string;
    /** The other button, where "Cancel" would read as the action. */
    readonly cancel?: string;
    readonly danger?: boolean;
    readonly busy?: boolean;
    readonly error?: string | null;
    readonly onConfirm: M;
    readonly onCancel: M;
  }
) =>
  AlertDialog(h, {
    key: options.key,
    props: { open: options.open },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => options.onCancel,
      Settled: () => undefined,
    },
    view: (dialog) =>
      confirmPopup(h, dialog, {
        title: options.title,
        detail: options.detail,
        error: options.error,
        ...(options.cancel !== undefined && { cancel: options.cancel }),
        confirm: h.button
          .class("btn", options.danger === true ? "btn-danger" : "btn-primary")
          .disabled(options.busy ?? false)
          .on("click", options.onConfirm)
          .children(options.confirm),
      }),
  });
