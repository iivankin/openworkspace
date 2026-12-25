import { discardQuestion, GuardedDialog, Icon } from "@open-workspace/core/ui";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { X } from "lucide";

/**
 * A dialog that isn't a single form (a bottom sheet on a phone): title, the
 * sentence under it, a body, and an optional footer. The caller owns
 * `open`; Esc, the backdrop and × send `onClose`, asking first if something
 * in it is `unsaved`.
 */
export const MailDialog = <M, R>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly open: boolean;
    readonly title: string;
    readonly detail?: string;
    readonly wide?: boolean;
    /** Something was entered that closing would lose. */
    readonly unsaved?: boolean;
    readonly onClose: M;
    readonly body: View.Content<M, R>;
    readonly footer?: View.Content<M, R>;
  }
) =>
  GuardedDialog(h, {
    key: options.key,
    props: { open: options.open, unsaved: options.unsaved === true },
    onEmit: { RequestedClose: () => options.onClose },
    view: (guarded) => {
      const { dialog } = guarded;

      return h.div.style({ display: "contents" }).children(
        dialog.portal(h.div)?.children(
          dialog.backdrop(h.div.class("backdrop")),
          dialog.viewport(h.div.class("viewport")).children(
            dialog
              .popup(
                h.div.class(
                  "dlg",
                  "mx-dlg",
                  options.wide === true && "mx-dlg-wide"
                )
              )
              .children(
                h.header.class("dlg-head").children(
                  dialog.title(h.h3).children(options.title),
                  dialog
                    .close(
                      h.button.class("dlg-x").attrs({
                        type: "button",
                        "aria-label": "Close",
                      })
                    )
                    .children(Icon(h, X))
                ),
                options.detail !== undefined &&
                  dialog
                    .description(h.p.class("sub2"))
                    .children(options.detail),
                options.body,
                options.footer === undefined
                  ? null
                  : h.footer.children(options.footer)
              )
          )
        ),
        discardQuestion(h, guarded)
      );
    },
  });
