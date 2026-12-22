import type { Html } from "effect/ui/html";
import { AlertDialog } from "effect/ui/kit";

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
      h.div.style({ display: "contents" }).children(
        dialog.portal(h.div)?.children(
          dialog.backdrop(h.div.class("backdrop")),
          dialog.viewport(h.div.class("viewport")).children(
            dialog.popup(h.div.class("dlg dlg-sm")).children(
              dialog.title(h.h3).children(options.title),
              options.detail !== undefined &&
                dialog.description(h.p.class("sub2")).children(options.detail),
              options.error != null &&
                h.div
                  .class("banner banner-warn")
                  .attr("role", "alert")
                  .children(h.div.children(h.small(options.error))),
              h.footer.children(
                dialog
                  .close(h.button.class("btn btn-quiet"))
                  .children("Cancel"),
                h.button
                  .class(
                    "btn",
                    options.danger === true ? "btn-danger" : "btn-primary"
                  )
                  .disabled(options.busy ?? false)
                  .on("click", options.onConfirm)
                  .children(options.confirm)
              )
            )
          )
        )
      ),
  });
